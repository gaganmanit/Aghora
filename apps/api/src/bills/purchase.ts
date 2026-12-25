import { and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import {
  aggregateQtyToMilli,
  ERROR_MESSAGES,
  formatINR,
  fyOf,
  normalizeBillNo,
  purchaseBillAmounts,
  purchaseBillCreateSchema,
  GOODS_RECEIVED_NOT_BILLED_ACCOUNT,
  MATERIALS_ACCOUNT,
  PURCHASE_BILL_PREFIX,
  qtyToMilli,
  qtyValuePaise,
  type DocStatus,
  type PurchaseBillCreate,
  type PurchaseBillPatch,
  type TdsSection,
} from '@aghora/shared';
import { isProjectCostCode, systemAccount, requiresProject } from '../accounting/accounts.js';
import { postEntry, type Actor, type PostLine } from '../accounting/posting.js';
import {
  attachmentsOf,
  docNotFound,
  hasAttachment,
  historyOf,
  registerDocType,
  todayIst,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { firstOpenDayWithReason, lockOpeningShared } from '../accounting/periods.js';
import { assertBillNotInOpening } from '../opening/documents.js';
import { dateText } from '../alerts/text.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { debitNotes, purchaseBillLines, purchaseBills, type PurchaseBillLineRow } from '../db/schema/bills.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { assertGstRates, assertProjectsExist, companyStateCode, loadParty, pick, unknownRef } from './common.js';
import { purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { billMatch } from '../procurement/match.js';
import { billedByLine } from '../procurement/purchase-orders.js';
import { assertNoPaymentWaiting } from './payables.js';

const DOC_TYPE = 'purchase_bill';
const UNIQUE_BILL_NO = 'purchase_bills_party_fy_bill_no_unique';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

const duplicateBillNo = (billNo: string) =>
  new DomainError('DUPLICATE_BILL_NO', 409, `This supplier already has bill ${billNo} in the same financial year`);

/** A bill checked against the masters and settings, with its amounts, ready to store. */
interface PreparedBill {
  header: Omit<typeof purchaseBills.$inferInsert, 'id' | 'createdBy' | 'status'>;
  lines: Array<Omit<typeof purchaseBillLines.$inferInsert, 'id' | 'billId'>>;
}

/**
 * Validates a bill and computes its GST/TDS amounts with the shared maths:
 * reverse charge → RCM_NOT_SUPPORTED; party a vendor/contractor (BAD_PARTY); rates in
 * `gst.rates` (GST_RATE_NOT_ALLOWED); line ledgers expense or fixed asset
 * (BAD_LINE_ACCOUNT); project-cost lines need a project, the line's or the bill's
 * (PROJECT_REQUIRED); GST needs the supplier's state (PARTY_STATE_REQUIRED); the bill
 * number is unique per supplier and FY, cancelled bills aside (DUPLICATE_BILL_NO); the
 * TDS may not exceed the (rounded) total (TDS_EXCEEDS_PAYABLE).
 * Inter-state = supplier state ≠ company state.
 */
async function prepareBill(db: DbOrTx, input: PurchaseBillCreate, selfId?: string): Promise<PreparedBill> {
  if (input.reverseCharge) {
    throw new DomainError('RCM_NOT_SUPPORTED', 422, 'Reverse-charge bills are not supported yet');
  }
  const party = await loadParty(db, input.partyId, ['vendor', 'contractor']);
  await assertGstRates(db, input.lines.map((l) => l.gstBps));
  await assertProjectsExist(db, [input.projectId, ...input.lines.map((l) => l.projectId)]);

  const accountIds = [...new Set(input.lines.map((l) => l.accountId))];
  const accountById = new Map(
    (await db.select().from(accounts).where(inArray(accounts.id, accountIds))).map((a) => [a.id, a]),
  );
  const fixedAssets = await systemAccount(db, '1200');
  await checkPoLink(db, input, party.id);
  await checkOpenGrns(db, input, party, accountById, selfId);
  input.lines.forEach((l, i) => {
    const account = accountById.get(l.accountId);
    if (!account) throw unknownRef(`Line ${i + 1}: unknown account`);
    if (l.poLineId) {
      // Goods on the order were taken into site stock at the GRN; the bill clears 2170.
      if (account.systemKey !== GOODS_RECEIVED_NOT_BILLED_ACCOUNT) {
        throw new DomainError('BAD_LINE_ACCOUNT', 422, `Line ${i + 1}: a line billing a purchase-order item goes to ${GOODS_RECEIVED_NOT_BILLED_ACCOUNT} Goods Received Not Billed`);
      }
      return;
    }
    const usable = !account.isGroup && account.active && (account.kind === 'expense' || account.parentId === fixedAssets.id);
    if (!usable) {
      throw new DomainError(
        'BAD_LINE_ACCOUNT',
        422,
        `Line ${i + 1}: ${account.code} ${account.name} cannot take a bill line; use an active expense or fixed-asset ledger`,
      );
    }
    if (requiresProject(account) && !(l.projectId ?? input.projectId)) {
      throw new DomainError('PROJECT_REQUIRED', 422, `Line ${i + 1}: ${account.code} ${account.name} needs a project`);
    }
  });

  const companyState = await companyStateCode(db);
  if (!party.stateCode && input.lines.some((l) => l.gstBps > 0)) {
    throw new DomainError('PARTY_STATE_REQUIRED', 422, `Set the state or GSTIN of ${party.name} to work out the GST`);
  }
  const interState = party.stateCode !== null && party.stateCode !== companyState;

  let tdsBps = 0;
  if (input.tdsSection) {
    const sections = await getSetting<Partial<Record<TdsSection, number>>>(db, 'tds.sections');
    const rate = sections[input.tdsSection];
    if (typeof rate !== 'number') {
      throw new DomainError('TDS_SECTION_NOT_CONFIGURED', 422, `No TDS rate is set for section ${input.tdsSection}`);
    }
    tdsBps = rate;
  }

  const { lines: lineTax, totals } = purchaseBillAmounts(input.lines, { interState, tdsBps });
  if (totals.payablePaise < 0) {
    throw new DomainError('TDS_EXCEEDS_PAYABLE', 422, 'The TDS is more than the bill total; check the amounts or the TDS section');
  }
  const fy = fyOf(input.billDate);
  const billNoNorm = normalizeBillNo(input.billNo);
  const [dup] = await db
    .select({ id: purchaseBills.id })
    .from(purchaseBills)
    .where(
      and(
        eq(purchaseBills.partyId, party.id),
        eq(purchaseBills.fy, fy),
        eq(purchaseBills.billNoNorm, billNoNorm),
        ne(purchaseBills.status, 'cancelled'),
        selfId ? ne(purchaseBills.id, selfId) : undefined,
      ),
    )
    .limit(1);
  if (dup) throw duplicateBillNo(input.billNo);
  await assertBillNotInOpening(db, party.id, input.billNo, input.billDate);
  const postingDate = await checkPostingDate(db, input);

  return {
    header: {
      partyId: party.id,
      billNo: input.billNo,
      billNoNorm,
      billDate: input.billDate,
      postingDate,
      fy,
      projectId: input.projectId ?? null,
      placeOfSupply: input.placeOfSupply,
      tdsSection: input.tdsSection ?? null,
      tdsBps,
      notes: input.notes ?? null,
      purchaseOrderId: input.purchaseOrderId ?? null,
      openGrnNote: input.openGrnNote?.trim() || null,
      interState,
      taxablePaise: totals.taxablePaise,
      cgstPaise: totals.cgstPaise,
      sgstPaise: totals.sgstPaise,
      igstPaise: totals.igstPaise,
      roundOffPaise: totals.roundOffPaise,
      totalPaise: totals.totalPaise,
      tdsPaise: totals.tdsPaise,
      payablePaise: totals.payablePaise,
    },
    lines: input.lines.map((l, i) => ({
      lineNo: i + 1,
      description: l.description,
      hsnSac: l.hsnSac ?? null,
      accountId: l.accountId,
      projectId: l.projectId ?? null,
      qty: l.qty,
      unit: l.unit,
      ratePaise: l.ratePaise,
      gstBps: l.gstBps,
      itcEligible: l.itcEligible,
      poLineId: l.poLineId ?? null,
      ...lineTax[i]!,
    })),
  };
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Pass 10, 1.1: the day the books take the bill, the bill date unless another is given. It is on or
 * after the bill date (POSTING_BEFORE_BILL); a later posting date is not after today
 * (POSTING_AFTER_TODAY); and its month is open, else 422 PERIOD_LOCKED naming the first open day.
 * Approval still checks the lock inside postEntry.
 */
async function checkPostingDate(db: DbOrTx, input: PurchaseBillCreate): Promise<string> {
  const postingDate = input.postingDate ?? input.billDate;
  if (postingDate < input.billDate) throw new DomainError('POSTING_BEFORE_BILL', 422, ERROR_MESSAGES.POSTING_BEFORE_BILL);
  if (postingDate !== input.billDate && postingDate > todayIst()) throw new DomainError('POSTING_AFTER_TODAY', 422, ERROR_MESSAGES.POSTING_AFTER_TODAY);
  const { date: open, reason, openingAsOf } = await firstOpenDayWithReason(db, postingDate);
  // Review C-1: before the opening's start day, the bill posts on that day (its bill date stays), or
  // on the first open day after it when the opening's own month is locked.
  if (reason === 'opening') throw new DomainError('BEFORE_OPENING', 422, ERROR_MESSAGES.BILL_BEFORE_OPENING(dateText(openingAsOf ?? open), dateText(open)));
  if (open !== postingDate) {
    const month = `${MONTH_NAMES[Number(postingDate.slice(5, 7)) - 1]} ${postingDate.slice(0, 4)}`;
    throw new DomainError('PERIOD_LOCKED', 422, ERROR_MESSAGES.BILL_MONTH_LOCKED(month, dateText(open)));
  }
  return postingDate;
}

/**
 * A bill against a purchase order: the order is issued (or since closed) and not cancelled
 * (PO_NOT_ISSUED), from the same vendor (PO_VENDOR_MISMATCH), for the bill's project
 * (PO_PROJECT_MISMATCH); every PO line on the bill is that order's (BAD_PO_LINE) and retains
 * its project (PO_LINE_PROJECT_MISMATCH). Without an order, no line may name a PO line.
 */
async function checkPoLink(db: DbOrTx, input: PurchaseBillCreate, partyId: string, stage: 'edit' | 'approve' = 'edit'): Promise<void> {
  const poLineIds = input.lines.map((l) => l.poLineId).filter((x): x is string => !!x);
  if (!input.purchaseOrderId) {
    if (poLineIds.length > 0) throw new DomainError('BAD_PO_LINE', 422, 'Choose the purchase order these lines are from');
    return;
  }
  // Keep order eligibility stable through the bill write, without making independent
  // bill preparations wait for each other. Cancellation takes an exclusive order lock.
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).for('share');
  if (!po) throw unknownRef('Unknown purchase order');
  if (po.status !== 'posted') throw new DomainError('PO_NOT_ISSUED', 422, 'Bills can be linked only to an issued purchase order');
  if (po.vendorId !== partyId) throw new DomainError('PO_VENDOR_MISMATCH', 422, 'The purchase order is with another vendor');
  if (input.projectId !== po.projectId) throw new DomainError('PO_PROJECT_MISMATCH', 422, "The bill's project must be the purchase order's");
  if (poLineIds.length > 0) {
    const ok = await db
      .select({ id: purchaseOrderLines.id })
      .from(purchaseOrderLines)
      .where(and(eq(purchaseOrderLines.poId, po.id), inArray(purchaseOrderLines.id, poLineIds)));
    if (new Set(ok.map((r) => r.id)).size !== new Set(poLineIds).size) throw new DomainError('BAD_PO_LINE', 422, 'A line is not from this purchase order');
    const index = input.lines.findIndex((line) => line.poLineId && (line.projectId ?? input.projectId) !== po.projectId);
    if (index >= 0) {
      const ids = [po.projectId, input.lines[index]!.projectId ?? input.projectId];
      const names = new Map((await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, ids))).map((p) => [p.id, p.name]));
      const site = names.get(po.projectId) ?? 'the order\'s site';
      // Bills verified before this check reach it at approval (code check 14 Dec, M-1).
      const next = stage === 'approve'
        ? `Send this bill back to draft, move the line to ${site}, then submit it again.`
        : `Move the line to ${site}.`;
      throw new DomainError('PO_LINE_PROJECT_MISMATCH', 422, `Line ${index + 1} is charged to ${names.get(ids[1]!) ?? 'another site'}, but its purchase order is for ${site}. Goods from an order stay on the order's site. ${next}`);
    }
  }
}

/**
 * Goods a vendor delivered against issued orders on these projects and that no live bill
 * (other than `excludeBillId`) has billed yet, valued at the PO rate, per order.
 */
export async function openGrns(db: DbOrTx, vendorId: string, projectIds: string[], excludeBillId?: string) {
  if (projectIds.length === 0) return [];
  const lines = await db
    .select({
      id: purchaseOrderLines.id,
      poId: purchaseOrders.id,
      poNo: purchaseOrders.docNo,
      projectId: purchaseOrders.projectId,
      receivedQty: purchaseOrderLines.receivedQty,
      ratePaise: purchaseOrderLines.ratePaise,
    })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .where(and(eq(purchaseOrders.vendorId, vendorId), inArray(purchaseOrders.projectId, projectIds), eq(purchaseOrders.status, 'posted'), sql`${purchaseOrderLines.receivedQty} > 0`));
  const billed = await billedByLine(db, lines.map((l) => l.id), excludeBillId);
  const byPo = new Map<string, { purchaseOrderId: string; poNo: string | null; projectId: string; valuePaise: number }>();
  for (const l of lines) {
    const left = qtyToMilli(l.receivedQty) - aggregateQtyToMilli(billed.get(l.id) ?? '0');
    if (left <= 0n) continue;
    const row = byPo.get(l.poId) ?? { purchaseOrderId: l.poId, poNo: l.poNo, projectId: l.projectId, valuePaise: 0 };
    row.valuePaise += qtyValuePaise(left, l.ratePaise);
    byPo.set(l.poId, row);
  }
  return [...byPo.values()].filter((r) => r.valuePaise > 0).sort((a, b) => (a.poNo ?? '').localeCompare(b.poNo ?? ''));
}

/**
 * A vendor's bill that puts lines on a project-cost ledger (5100-5699) without a PO line,
 * while the vendor has goods received and not billed on that project, would charge the
 * material twice (once on issue from site stock, once on the bill) and leave 2170 open. Such a
 * bill needs `openGrnNote` saying why the lines are a separate charge (OPEN_GRNS_UNBILLED).
 */
async function checkOpenGrns(
  db: DbOrTx,
  input: PurchaseBillCreate,
  party: { id: string; name: string; type: string },
  accountById: Map<string, { code: string }>,
  selfId?: string,
): Promise<void> {
  if (party.type !== 'vendor' || input.openGrnNote?.trim()) return;
  const projectIds = [
    ...new Set(
      input.lines
        .filter((l) => !l.poLineId && isProjectCostCode(accountById.get(l.accountId)?.code ?? ''))
        .map((l) => l.projectId ?? input.projectId)
        .filter((p): p is string => !!p),
    ),
  ];
  const open = await openGrns(db, party.id, projectIds, selfId);
  if (open.length === 0) return;
  const list = open.map((o) => `${o.poNo ?? 'an order'} (${formatINR(o.valuePaise)})`).join(', ');
  throw new DomainError(
    'OPEN_GRNS_UNBILLED',
    422,
    `${party.name} has goods received and not billed on this project: ${list}. Bill them against the purchase order, or say why these lines are a separate charge.`,
  );
}

/** Stores prepared values on an existing bill (header updated, lines replaced). */
async function saveBill(tx: Tx, id: string, prepared: PreparedBill): Promise<void> {
  try {
    await tx
      .update(purchaseBills)
      .set({ ...prepared.header, updatedAt: new Date() })
      .where(eq(purchaseBills.id, id));
  } catch (err) {
    if (isUniqueViolation(err, UNIQUE_BILL_NO)) throw duplicateBillNo(prepared.header.billNo);
    throw err;
  }
  await tx.delete(purchaseBillLines).where(eq(purchaseBillLines.billId, id));
  await tx.insert(purchaseBillLines).values(prepared.lines.map((l) => ({ ...l, billId: id })));
}

async function linesOf(db: DbOrTx, billId: string): Promise<PurchaseBillLineRow[]> {
  return db
    .select()
    .from(purchaseBillLines)
    .where(eq(purchaseBillLines.billId, billId))
    .orderBy(asc(purchaseBillLines.lineNo));
}

function lineDto(l: PurchaseBillLineRow) {
  return {
    id: l.id,
    lineNo: l.lineNo,
    description: l.description,
    hsnSac: l.hsnSac,
    accountId: l.accountId,
    projectId: l.projectId,
    qty: l.qty,
    unit: l.unit,
    ratePaise: l.ratePaise,
    gstBps: l.gstBps,
    itcEligible: l.itcEligible,
    poLineId: l.poLineId,
    taxablePaise: l.taxablePaise,
    cgstPaise: l.cgstPaise,
    sgstPaise: l.sgstPaise,
    igstPaise: l.igstPaise,
  };
}

/** Header columns as the API shows them (the normalised bill number is internal). */
const headerColumns = {
  id: purchaseBills.id,
  partyId: purchaseBills.partyId,
  partyName: parties.name,
  billNo: purchaseBills.billNo,
  billDate: purchaseBills.billDate,
  postingDate: purchaseBills.postingDate,
  fy: purchaseBills.fy,
  projectId: purchaseBills.projectId,
  placeOfSupply: purchaseBills.placeOfSupply,
  interState: purchaseBills.interState,
  tdsSection: purchaseBills.tdsSection,
  tdsBps: purchaseBills.tdsBps,
  notes: purchaseBills.notes,
  purchaseOrderId: purchaseBills.purchaseOrderId,
  poNo: purchaseOrders.docNo,
  openGrnNote: purchaseBills.openGrnNote,
  taxablePaise: purchaseBills.taxablePaise,
  cgstPaise: purchaseBills.cgstPaise,
  sgstPaise: purchaseBills.sgstPaise,
  igstPaise: purchaseBills.igstPaise,
  roundOffPaise: purchaseBills.roundOffPaise,
  totalPaise: purchaseBills.totalPaise,
  tdsPaise: purchaseBills.tdsPaise,
  payablePaise: purchaseBills.payablePaise,
  status: purchaseBills.status,
  docNo: purchaseBills.docNo,
  journalEntryId: purchaseBills.journalEntryId,
  createdBy: purchaseBills.createdBy,
  createdAt: purchaseBills.createdAt,
  updatedAt: purchaseBills.updatedAt,
};

/** A bill with its lines, attachments and workflow history; 404 DOC_NOT_FOUND. */
export async function getPurchaseBill(db: DbOrTx, id: string) {
  const [bill] = await db
    .select(headerColumns)
    .from(purchaseBills)
    .innerJoin(parties, eq(parties.id, purchaseBills.partyId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, purchaseBills.purchaseOrderId))
    .where(eq(purchaseBills.id, id));
  if (!bill) throw docNotFound();
  const lines = (await linesOf(db, id)).map(lineDto);
  const notes = await db
    .select({ id: debitNotes.id, docNo: debitNotes.docNo, date: debitNotes.date, status: debitNotes.status, reason: debitNotes.reason, totalPaise: debitNotes.totalPaise })
    .from(debitNotes)
    .where(and(eq(debitNotes.billId, id), ne(debitNotes.status, 'cancelled')))
    .orderBy(asc(debitNotes.date), asc(debitNotes.createdAt));
  return {
    ...bill,
    lines,
    /** Live debit notes against this bill (Pass 7, 3.5); the posted ones lower what the supplier is owed. */
    debitNotes: notes,
    debitNotesPaise: notes.filter((n) => n.status === 'posted').reduce((sum, n) => sum + n.totalPaise, 0),
    match: await billMatch(db, { id, purchaseOrderId: bill.purchaseOrderId, lines }),
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}

export type PurchaseBillDetail = Awaited<ReturnType<typeof getPurchaseBill>>;

/** Bills (without lines), newest first; `projectIds` limits them to those projects. */
export async function listPurchaseBills(db: DbOrTx, filter: { status?: DocStatus; projectIds?: string[] }) {
  if (filter.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    filter.status ? eq(purchaseBills.status, filter.status) : undefined,
    filter.projectIds ? inArray(purchaseBills.projectId, filter.projectIds) : undefined,
  ];
  return db
    .select(headerColumns)
    .from(purchaseBills)
    .innerJoin(parties, eq(parties.id, purchaseBills.partyId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, purchaseBills.purchaseOrderId))
    .where(and(...conds))
    .orderBy(desc(purchaseBills.billDate), desc(purchaseBills.createdAt));
}

const VIEW_HEADER = [
  'id',
  'partyId',
  'partyName',
  'billNo',
  'billDate',
  'postingDate',
  'fy',
  'projectId',
  'placeOfSupply',
  'interState',
  'tdsSection',
  'notes',
  'purchaseOrderId',
  'poNo',
  'status',
  'docNo',
  'createdBy',
  'createdAt',
  'updatedAt',
] as const;
const VIEW_LINE = ['lineNo', 'description', 'hsnSac', 'accountId', 'projectId', 'qty', 'unit', 'gstBps', 'itcEligible', 'poLineId'] as const;

/** A bill as a supervisor sees it: no rates, amounts, taxes, totals, TDS or attachments. */
export function billWithoutMoney(bill: PurchaseBillDetail) {
  return {
    ...pick(bill, VIEW_HEADER),
    lines: bill.lines.map((l) => pick(l, VIEW_LINE)),
    history: bill.history,
  };
}

/** A list row as a supervisor sees it. */
export function billSummaryWithoutMoney(bill: Awaited<ReturnType<typeof listPurchaseBills>>[number]) {
  return pick(bill, VIEW_HEADER);
}

function snapshot(bill: PurchaseBillDetail) {
  const { attachments: _files, history: _history, match: _match, debitNotes: _notes, debitNotesPaise: _notesPaise, ...rest } = bill;
  return rest;
}

/** Creates a draft bill (already parsed with purchaseBillCreateSchema). */
export async function createPurchaseBill(
  tx: Tx,
  input: PurchaseBillCreate,
  actor: Actor,
  audit: AuditInfo = {},
): Promise<PurchaseBillDetail> {
  const prepared = await prepareBill(tx, input);
  let id: string;
  try {
    const [row] = await tx
      .insert(purchaseBills)
      .values({ ...prepared.header, createdBy: actor.id })
      .returning({ id: purchaseBills.id });
    id = row!.id;
  } catch (err) {
    if (isUniqueViolation(err, UNIQUE_BILL_NO)) throw duplicateBillNo(input.billNo);
    throw err;
  }
  await tx.insert(purchaseBillLines).values(prepared.lines.map((l) => ({ ...l, billId: id })));
  const after = await getPurchaseBill(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'purchase_bills', entityId: id, after: snapshot(after) });
  return after;
}

/** The stored bill as create input, for re-validation. */
function asInput(bill: PurchaseBillDetail): PurchaseBillCreate {
  return {
    partyId: bill.partyId,
    billNo: bill.billNo,
    billDate: bill.billDate,
    // A posting date equal to the bill date is the default: it follows the bill date when that is edited.
    postingDate: bill.postingDate === bill.billDate ? null : bill.postingDate,
    projectId: bill.projectId,
    placeOfSupply: bill.placeOfSupply,
    tdsSection: bill.tdsSection as TdsSection | null,
    notes: bill.notes,
    purchaseOrderId: bill.purchaseOrderId,
    openGrnNote: bill.openGrnNote,
    lines: bill.lines.map((l) => ({
      description: l.description,
      hsnSac: l.hsnSac,
      accountId: l.accountId,
      projectId: l.projectId,
      qty: l.qty,
      unit: l.unit,
      ratePaise: l.ratePaise,
      gstBps: l.gstBps,
      itcEligible: l.itcEligible,
      poLineId: l.poLineId,
    })),
  };
}

/** Edits a draft bill (creator only; 409 NOT_EDITABLE once submitted). `lines` replaces all lines. */
export async function updatePurchaseBill(
  tx: Tx,
  id: string,
  patch: PurchaseBillPatch,
  actor: Actor,
  audit: AuditInfo = {},
): Promise<PurchaseBillDetail> {
  const [locked] = await tx.select().from(purchaseBills).where(eq(purchaseBills.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} bill cannot be edited`);
  if (locked.createdBy !== actor.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft bill');
  const before = await getPurchaseBill(tx, id);
  const merged = purchaseBillCreateSchema.parse({ ...asInput(before), ...patch });
  await saveBill(tx, id, await prepareBill(tx, merged, id));
  const after = await getPurchaseBill(tx, id);
  await writeAudit(tx, {
    actor,
    ...audit,
    action: 'update',
    entity: 'purchase_bills',
    entityId: id,
    before: snapshot(before),
    after: snapshot(after),
  });
  return after;
}

/**
 * Journal lines of a bill: Dr each line's ledger (taxable, plus its tax when no input
 * credit; the line's project, else the bill's), Dr 1170/1171/1172 input credit, Cr 2110
 * payable and Cr 2140 TDS (both tagged with the supplier), and 5900 round off on
 * whichever side balances the entry. Zero amounts are left out.
 *
 * A line billing a purchase-order item clears 2170 Goods Received Not Billed with what the
 * GRNs credited for that quantity: bill qty × PO rate, tagged with the vendor. The rest of the
 * line's cost (bill rate above or below the PO rate, and GST that is not input credit) is
 * charged to 5100 Materials of the project, as the material has been or will be consumed
 * there at the PO rate. A quantity billed ahead of receipt leaves 2170 in debit for the
 * vendor until the GRN credits it.
 */
export async function billJournalLines(db: DbOrTx, bill: PurchaseBillDetail): Promise<PostLine[]> {
  const id = async (code: string) => (await systemAccount(db, code)).id;
  const out: PostLine[] = [];
  const itc = { cgst: 0, sgst: 0, igst: 0 };
  const poLineIds = bill.lines.map((l) => l.poLineId).filter((x): x is string => !!x);
  const poRate = new Map(
    poLineIds.length
      ? (await db.select({ id: purchaseOrderLines.id, ratePaise: purchaseOrderLines.ratePaise }).from(purchaseOrderLines).where(inArray(purchaseOrderLines.id, poLineIds))).map((r) => [r.id, r.ratePaise])
      : [],
  );
  for (const l of bill.lines) {
    const tax = l.cgstPaise + l.sgstPaise + l.igstPaise;
    if (l.itcEligible) {
      itc.cgst += l.cgstPaise;
      itc.sgst += l.sgstPaise;
      itc.igst += l.igstPaise;
    }
    const amount = l.taxablePaise + (l.itcEligible ? 0 : tax);
    const projectId = l.projectId ?? bill.projectId;
    const project = projectId ? { projectId } : {};
    if (l.poLineId) {
      const grni = qtyValuePaise(qtyToMilli(l.qty), poRate.get(l.poLineId)!);
      if (grni > 0) out.push({ accountId: l.accountId, ...project, partyId: bill.partyId, debitPaise: grni });
      const variance = amount - grni;
      if (variance > 0) out.push({ accountId: await id(MATERIALS_ACCOUNT), ...project, debitPaise: variance });
      if (variance < 0) out.push({ accountId: await id(MATERIALS_ACCOUNT), ...project, creditPaise: -variance });
      continue;
    }
    if (amount > 0) out.push({ accountId: l.accountId, ...project, debitPaise: amount });
  }
  for (const [code, amount] of [['1170', itc.cgst], ['1171', itc.sgst], ['1172', itc.igst]] as const) {
    if (amount > 0) out.push({ accountId: await id(code), debitPaise: amount });
  }
  if (bill.payablePaise > 0) out.push({ accountId: await id('2110'), partyId: bill.partyId, creditPaise: bill.payablePaise });
  if (bill.tdsPaise > 0) out.push({ accountId: await id('2140'), partyId: bill.partyId, creditPaise: bill.tdsPaise });
  if (bill.roundOffPaise > 0) out.push({ accountId: await id('5900'), debitPaise: bill.roundOffPaise });
  if (bill.roundOffPaise < 0) out.push({ accountId: await id('5900'), creditPaise: -bill.roundOffPaise });
  return out;
}

type BillDoc = WorkflowDoc & { billNo: string };

const docColumns = {
  id: purchaseBills.id,
  status: purchaseBills.status,
  // The books' date (Pass 10, 1.1): month close and the lock rule count a draft in its posting month.
  date: purchaseBills.postingDate,
  projectId: purchaseBills.projectId,
  createdBy: purchaseBills.createdBy,
  journalEntryId: purchaseBills.journalEntryId,
  billNo: purchaseBills.billNo,
};

registerDocType<BillDoc>(DOC_TYPE, {
  table: purchaseBills,
  postsToLedger: true,

  async load(db, id) {
    const [row] = await db.select(docColumns).from(purchaseBills).where(eq(purchaseBills.id, id));
    return row ?? null;
  },

  async loadForUpdate(tx, id) {
    const [row] = await tx.select(docColumns).from(purchaseBills).where(eq(purchaseBills.id, id)).for('update');
    return row ?? null;
  },

  // Re-checks the bill against today's masters and settings (and refreshes its amounts),
  // and needs the bill photo.
  async beforeSubmit(tx, doc) {
    const bill = await getPurchaseBill(tx, doc.id);
    await saveBill(tx, doc.id, await prepareBill(tx, asInput(bill), doc.id));
    if (!(await hasAttachment(tx, DOC_TYPE, doc.id))) {
      throw new DomainError('ATTACHMENT_REQUIRED', 422, 'Attach a photo of the bill before submitting it');
    }
  },

  /**
   * A bill whose 3-way match is off (beyond setting `match.tolerance_pct`) is approved only
   * with a comment saying why (MATCH_COMMENT_REQUIRED); such an approval is audited with the
   * match.
   */
  async beforeApprove(tx, doc, comment, actor) {
    const bill = await getPurchaseBill(tx, doc.id);
    // Re-review N-1: an opening approved since the bill was entered may hold it. The shared lock
    // waits for an approval in flight, so its posted opening is seen here.
    await lockOpeningShared(tx);
    await assertBillNotInOpening(tx, bill.partyId, bill.billNo, bill.billDate);
    // Recheck legacy verified rows too; a match comment cannot move received stock to another site.
    await checkPoLink(tx, asInput(bill), bill.partyId, 'approve');
    if (!bill.match || bill.match.status === 'matched') return;
    if (!comment) {
      throw new DomainError(
        'MATCH_COMMENT_REQUIRED',
        422,
        `This bill does not match its purchase order and deliveries (${bill.match.status === 'qty_mismatch' ? 'quantity' : 'rate'}); say why it should be approved`,
      );
    }
    await writeAudit(tx, {
      actor,
      action: 'approve_with_mismatch',
      entity: 'purchase_bills',
      entityId: doc.id,
      after: { comment, match: bill.match },
    });
  },

  // A bill with live debit notes is cancelled only after them (their entries reverse its own).
  async beforeCancel(tx, doc) {
    const [note] = await tx.select({ id: debitNotes.id }).from(debitNotes).where(and(eq(debitNotes.billId, doc.id), ne(debitNotes.status, 'cancelled'))).limit(1);
    if (note) throw new DomainError('BILL_HAS_DEBIT_NOTES', 409, ERROR_MESSAGES.BILL_HAS_DEBIT_NOTES);
    await assertNoPaymentWaiting(tx, 'purchase_bill', doc.id);
  },

  async post(tx, doc, actor) {
    const bill = await getPurchaseBill(tx, doc.id);
    return postEntry(
      tx,
      {
        date: bill.postingDate,
        narration: `Purchase bill ${bill.billNo} from ${bill.partyName}`,
        sourceType: DOC_TYPE,
        sourceId: bill.id,
        prefix: PURCHASE_BILL_PREFIX,
        lines: await billJournalLines(tx, bill),
      },
      actor,
    );
  },

  // The office only. Supervisors get a money-free view from the GET route, never the
  // document, its attachments (bill photos show amounts) or a place in the workflow.
  canRead: (user) => user.role !== 'supervisor',

  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: purchaseBills.id,
        status: purchaseBills.status,
        date: purchaseBills.postingDate,
        amountPaise: purchaseBills.totalPaise,
        narration: sql<string>`${parties.name} || ' bill ' || ${purchaseBills.billNo}`,
        projectId: purchaseBills.projectId,
        createdBy: purchaseBills.createdBy,
        createdAt: purchaseBills.createdAt,
      })
      .from(purchaseBills)
      .innerJoin(parties, eq(parties.id, purchaseBills.partyId))
      .where(inArray(purchaseBills.status, statuses));
  },
});
