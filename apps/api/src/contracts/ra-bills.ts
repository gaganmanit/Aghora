import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  payablePaySchema,
  ACTIONS,
  ERROR_MESSAGES,
  CONTRACTOR_ADVANCES_ACCOUNT,
  CONTRACTOR_RECOVERIES_ACCOUNT,
  DOC_STATUSES,
  dateSchema,
  defaultAdvanceRecovery,
  formatINR,
  fyOf,
  milliToQty,
  qtyToMilli,
  RA_BILL_PREFIX,
  raBillAmounts,
  raBillCreateSchema,
  raBillPatchSchema,
  RETENTION_PAYABLE_ACCOUNT,
  SUBCONTRACT_ACCOUNT,
  type DocStatus,
  type RaBillCreate,
  type RaBillPatch,
  type TdsSection,
  tdsLimitNote,
} from '@aghora/shared';
import { assertWorkOrderQuality } from '../quality/gate.js';
import { systemAccount } from '../accounting/accounts.js';
import { firstOpenDayWithReason, lockOpeningShared } from '../accounting/periods.js';
import { assertBillNotInOpening } from '../opening/documents.js';
import { dateText } from '../alerts/text.js';
import { postEntry, reverseEntry, type Actor, type PostLine } from '../accounting/posting.js';
import {
  assertCanRead,
  attachmentsOf,
  docNotFound,
  getDocType,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { measurementBooks, measurementLines, raBillDeductions, raBillLines, raBills, workOrderItems, workOrderMilestones, workOrders } from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { contractorRecoveries } from '../db/schema/inventory.js';
import { DomainError, isUniqueViolation, conflict } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { actorAndAudit, omit, partyBalance, qtyOut, type AuditInfo } from './common.js';
import { advanceRecovered } from './work-orders.js';
import { openingApplied } from './openingApplied.js';
import { materialCheck } from './materialCheck.js';
import { assertNoPaymentWaiting, draftPayablePayment, payableFor, payStatuses } from '../bills/payables.js';
import { recoveriesByIds, recoveriesOnLiveBills, reopenRaBillRecoveries, settleRaBillRecoveries } from '../inventory/recoveries.js';
import { nextRevision, revisionChanged, ifMatchRevision } from '../db/revision.js';

const DOC_TYPE = 'ra_bill';
const OPEN_BILL_INDEX = 'ra_bills_one_open_per_wo';
const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();
const assertRevision = (current: Date, expected?: string) => {
  if (revisionChanged(expected, current)) {
    throw conflict('RA_BILL_CHANGED');
  }
};
const listQuery = z.object({
  status: z.enum(DOC_STATUSES).optional(),
  workOrderId: z.string().uuid().optional(),
  contractorId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
});
const previewQuery = z.object({ billDate: dateSchema.optional() });

const openBillExists = () => new DomainError('OPEN_RA_BILL_EXISTS', 409, 'This work order already has an RA bill in progress; finish or discard it first');

interface PreparedRa {
  header: Omit<typeof raBills.$inferInsert, 'id' | 'createdBy' | 'status' | 'raSeq'>;
  lines: Array<Omit<typeof raBillLines.$inferInsert, 'id' | 'raBillId'>>;
  deductions: Array<Omit<typeof raBillDeductions.$inferInsert, 'id' | 'raBillId'>>;
  mbIds: string[];
  /** What the advance recovery may not exceed, for the form. */
  advance: { agreedPaise: number; outstandingPaise: number; onLedgerPaise: number; defaultPaise: number };
}

/** Serialises claims across work orders before checking recovery status and existing live holds. */
async function lockRecoveryReservations(tx: Tx, deductions: RaBillCreate['deductions']) {
  const ids = [...new Set(deductions.flatMap((d) => d.recoveryId ? [d.recoveryId] : []))];
  if (!ids.length) return;
  // Keep the same order as settlement and reopening when a bill takes several recoveries.
  await tx.select({ id: contractorRecoveries.id }).from(contractorRecoveries)
    .where(inArray(contractorRecoveries.id, ids)).orderBy(asc(contractorRecoveries.id)).for('update');
}

/**
 * Deduction lines that point at a site recovery (wastage or a lost tool, from stream B's
 * contractor_recoveries): the recovery must be this contractor's (RECOVERY_OTHER_CONTRACTOR),
 * open (RECOVERY_NOT_OPEN), on no other live RA bill (RECOVERY_ON_OTHER_BILL) and on the bill once
 * (DUPLICATE_RECOVERY). The line deducts it in full: kind and amount come from the recovery.
 */
async function linkRecoveries(db: DbOrTx, input: RaBillCreate['deductions'], contractorId: string, billId?: string) {
  const ids = input.flatMap((d) => (d.recoveryId ? [d.recoveryId] : []));
  if (new Set(ids).size !== ids.length) throw new DomainError('DUPLICATE_RECOVERY', 422, 'A recovery is on this bill twice');
  const recs = await recoveriesByIds(db, ids);
  const held = await recoveriesOnLiveBills(db, ids, billId);
  if (held[0]) throw new DomainError('RECOVERY_ON_OTHER_BILL', 409, `${recs.get(held[0].recoveryId!)?.sourceNo ?? 'A recovery'} is already on RA bill ${held[0].raSeq} of this contractor`);
  return input.map((d) => {
    if (!d.recoveryId) return { ...d, recoveryId: null };
    const r = recs.get(d.recoveryId);
    if (!r) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown recovery');
    if (r.contractorId !== contractorId) throw new DomainError('RECOVERY_OTHER_CONTRACTOR', 422, `${r.sourceNo} is recoverable from another contractor`);
    if (r.status !== 'open') throw new DomainError('RECOVERY_NOT_OPEN', 409, `${r.sourceNo} is already ${r.status}; take it off the bill`);
    return { kind: r.sourceType === 'wastage' ? ('wastage' as const) : ('other' as const), reason: d.reason, amountPaise: r.amountPaise, recoveryId: r.id };
  });
}

/**
 * Builds an RA bill from the work order's verified measurements not billed before: with
 * `held`, only the sheets this bill already holds; otherwise every unheld verified sheet dated
 * on or before the bill date (plus this bill's own). Checks: the order issued and open
 * (WO_NOT_OPEN), dated from the order date to today, something to bill (NOTHING_TO_BILL); the
 * advance recovery within what the order still has outstanding (ADVANCE_EXCEEDS_OUTSTANDING)
 * and what the contractor's 1140 ledger shows as paid (ADVANCE_NOT_PAID); deductions within
 * the bill (DEDUCTIONS_EXCEED_BILL). GST only for a registered contractor; inter-state when
 * the contractor's state differs from the site's (place of supply of works on immovable property).
 */
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Pass 11, 3.8: the day the books take the RA bill, the bill date unless another is given (as Pass 10
 * did for supplier bills). It is on or after the bill date (POSTING_BEFORE_BILL); a later posting
 * date is not after today (POSTING_AFTER_TODAY); and its month is open, else 422 PERIOD_LOCKED
 * naming the first open day. Approval still checks the lock inside postEntry.
 */
/**
 * Review M-14 (0132): this code sets an RA bill's posting date itself, so the table's trigger must
 * not move it with the bill date (it does that only for older code that knows nothing of it).
 */
async function postingDateAware(tx: Tx): Promise<void> {
  await tx.execute(sql`select set_config('aghora.ra_posting_date_aware', 'on', true)`);
}

async function checkPostingDate(db: DbOrTx, input: RaBillCreate): Promise<string> {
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

async function prepareRa(db: DbOrTx, input: RaBillCreate, opts: { billId?: string; held?: boolean; preview?: boolean } = {}): Promise<PreparedRa> {
  const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, input.workOrderId));
  if (!wo) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown work order');
  if (wo.status !== 'posted' || wo.workStatus !== 'open') throw new DomainError('WO_NOT_OPEN', 409, 'RA bills are made only on an issued, open work order');
  if (input.billDate < wo.woDate) throw new DomainError('BAD_DATE', 422, 'An RA bill cannot be dated before its work order');
  if (input.billDate > todayIst()) throw new DomainError('FUTURE_DATE', 422, 'An RA bill cannot be dated in the future');
  const postingDate = opts.preview ? (input.postingDate ?? input.billDate) : await checkPostingDate(db, input);
  if (!opts.preview) await assertBillNotInOpening(db, wo.contractorId, input.contractorBillNo, input.billDate);
  const [contractor] = await db.select().from(parties).where(eq(parties.id, wo.contractorId));
  const [project] = await db.select().from(projects).where(eq(projects.id, wo.projectId));

  const mbWhere = opts.held
    ? eq(measurementBooks.raBillId, opts.billId!)
    : or(
        and(isNull(measurementBooks.raBillId), lte(measurementBooks.mbDate, input.billDate)),
        opts.billId ? eq(measurementBooks.raBillId, opts.billId) : undefined,
      );
  const mbs = await db
    .select({ id: measurementBooks.id, mbDate: measurementBooks.mbDate })
    .from(measurementBooks)
    .where(and(eq(measurementBooks.workOrderId, wo.id), eq(measurementBooks.status, 'posted'), mbWhere));
  const mbIds = mbs.map((m) => m.id);
  if (mbs.some((m) => m.mbDate > input.billDate)) throw new DomainError('BAD_DATE', 422, 'The bill date is before a measurement it bills');

  const items = await db.select().from(workOrderItems).where(eq(workOrderItems.workOrderId, wo.id)).orderBy(asc(workOrderItems.lineNo));
  const measured = mbIds.length
    ? await db
        .select({ id: measurementLines.woItemId, qty: sql<string>`sum(${measurementLines.qty})::numeric(14,3)::text` })
        .from(measurementLines)
        .where(inArray(measurementLines.mbId, mbIds))
        .groupBy(measurementLines.woItemId)
    : [];
  const thisBy = new Map(measured.map((m) => [m.id, qtyToMilli(m.qty)]));
  const prev = await db
    .select({ id: raBillLines.woItemId, qty: sql<string>`sum(${raBillLines.thisQty})::numeric(14,3)::text` })
    .from(raBillLines)
    .innerJoin(raBills, eq(raBills.id, raBillLines.raBillId))
    .where(and(eq(raBills.workOrderId, wo.id), eq(raBills.status, 'posted')))
    .groupBy(raBillLines.woItemId);
  const prevBy = new Map(prev.map((p) => [p.id, qtyToMilli(p.qty)]));
  const billItems = items.filter((i) => (thisBy.get(i.id) ?? 0n) > 0n);
  if (billItems.length === 0) throw new DomainError('NOTHING_TO_BILL', 422, 'No verified, unbilled measurements on this work order up to the bill date');

  let tdsBps = 0;
  if (wo.tdsSection) {
    const sections = await getSetting<Partial<Record<TdsSection, number>>>(db, 'tds.sections');
    const rate = sections[wo.tdsSection as TdsSection];
    if (typeof rate !== 'number') throw new DomainError('TDS_SECTION_NOT_CONFIGURED', 422, `No TDS rate is set for section ${wo.tdsSection}`);
    tdsBps = rate;
  }
  const gstRegistered = !!contractor!.gstin;
  const interState = gstRegistered && contractor!.stateCode !== null && contractor!.stateCode !== project!.stateCode;
  const lineInputs = billItems.map((i) => ({ qty: milliToQty(thisBy.get(i.id)!), ratePaise: i.ratePaise, gstBps: i.gstBps }));
  const gross = raBillAmounts(lineInputs, { interState, gstRegistered, retentionBps: 0, tdsBps: 0, advanceRecoveryPaise: 0, deductionsPaise: 0 }).totals.grossPaise;

  // Pass 12, 4.3: an opening advance applied to the order is recovered with its own, at the order's
  // share or, when it has none, at the largest share given when applied.
  const opening = await openingApplied(db, wo.id);
  const outstanding = Math.max(0, wo.advancePaise + opening.appliedPaise - (await advanceRecovered(db, wo.id, opts.billId)));
  const onLedger = Math.max(0, await partyBalance(db, CONTRACTOR_ADVANCES_ACCOUNT, wo.contractorId));
  const defaultPaise = defaultAdvanceRecovery(gross, wo.advanceRecoveryBps || opening.recoveryBps, Math.min(outstanding, onLedger));
  const advance = input.advanceRecoveryPaise ?? defaultPaise;
  if (advance > outstanding) {
    throw new DomainError('ADVANCE_EXCEEDS_OUTSTANDING', 422, `Only ₹${(outstanding / 100).toLocaleString('en-IN')} of the work order's advance is still to be recovered`);
  }
  if (advance > onLedger) {
    throw new DomainError('ADVANCE_NOT_PAID', 422, `The contractor's advance ledger (1140) shows only ₹${(onLedger / 100).toLocaleString('en-IN')} paid`);
  }
  const deductions = await linkRecoveries(db, input.deductions, wo.contractorId, opts.billId);
  const deductionsPaise = deductions.reduce((s, d) => s + d.amountPaise, 0);
  const { lines: tax, totals } = raBillAmounts(lineInputs, {
    interState,
    gstRegistered,
    retentionBps: wo.retentionBps,
    tdsBps,
    advanceRecoveryPaise: advance,
    deductionsPaise,
  });
  if (totals.netPayablePaise < 0) {
    throw new DomainError('DEDUCTIONS_EXCEED_BILL', 422, 'Retention, TDS, advance and deductions are more than the bill; reduce the deductions');
  }
  const [prevGross] = await db
    .select({ v: sql<string>`coalesce(sum(${raBills.grossPaise}), 0)::text` })
    .from(raBills)
    .where(and(eq(raBills.workOrderId, wo.id), eq(raBills.status, 'posted')));

  return {
    header: {
      workOrderId: wo.id,
      contractorId: wo.contractorId,
      projectId: wo.projectId,
      billDate: input.billDate,
      postingDate,
      fy: fyOf(input.billDate),
      contractorBillNo: input.contractorBillNo ?? null,
      placeOfSupply: project!.stateCode,
      interState,
      gstRegistered,
      itcEligible: project!.type === 'turnkey',
      retentionBps: wo.retentionBps,
      tdsSection: wo.tdsSection,
      tdsBps,
      previousGrossPaise: Number(prevGross?.v ?? 0),
      ...totals,
      notes: input.notes ?? null,
    },
    lines: billItems.map((i, n) => ({
      lineNo: n + 1,
      woItemId: i.id,
      description: i.description,
      uom: i.uom,
      ratePaise: i.ratePaise,
      gstBps: gstRegistered ? i.gstBps : 0,
      prevQty: milliToQty(prevBy.get(i.id) ?? 0n),
      thisQty: milliToQty(thisBy.get(i.id)!),
      ...tax[n]!,
    })),
    deductions: deductions.map((d, n) => ({ lineNo: n + 1, kind: d.kind, reason: d.reason, amountPaise: d.amountPaise, recoveryId: d.recoveryId ?? null })),
    mbIds,
    advance: { agreedPaise: wo.advancePaise + opening.appliedPaise, outstandingPaise: outstanding, onLedgerPaise: onLedger, defaultPaise },
  };
}

async function writeChildren(tx: Tx, id: string, p: PreparedRa) {
  await tx.delete(raBillLines).where(eq(raBillLines.raBillId, id));
  await tx.insert(raBillLines).values(p.lines.map((l) => ({ ...l, raBillId: id })));
  await tx.delete(raBillDeductions).where(eq(raBillDeductions.raBillId, id));
  if (p.deductions.length) await tx.insert(raBillDeductions).values(p.deductions.map((d) => ({ ...d, raBillId: id })));
  // Hold exactly these sheets: release the rest this bill held, take the new ones.
  await tx.update(measurementBooks).set({ raBillId: null, updatedAt: new Date() }).where(eq(measurementBooks.raBillId, id));
  await tx.update(measurementBooks).set({ raBillId: id, updatedAt: new Date() }).where(inArray(measurementBooks.id, p.mbIds));
}

/** An RA bill with its abstract lines, deductions, the measurement sheets it bills, the work order, and history. */
export async function getRaBill(db: DbOrTx, id: string) {
  const [h] = await db
    .select({
      id: raBills.id,
      docNo: raBills.docNo,
      raSeq: raBills.raSeq,
      workOrderId: raBills.workOrderId,
      woNo: workOrders.docNo,
      woTitle: workOrders.title,
      woDate: workOrders.woDate,
      woValuePaise: workOrders.valuePaise,
      contractModel: workOrders.contractModel,
      contractorId: raBills.contractorId,
      contractorName: parties.name,
      projectId: raBills.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      billDate: raBills.billDate,
      postingDate: raBills.postingDate,
      fy: raBills.fy,
      contractorBillNo: raBills.contractorBillNo,
      placeOfSupply: raBills.placeOfSupply,
      interState: raBills.interState,
      gstRegistered: raBills.gstRegistered,
      itcEligible: raBills.itcEligible,
      retentionBps: raBills.retentionBps,
      tdsSection: raBills.tdsSection,
      tdsBps: raBills.tdsBps,
      previousGrossPaise: raBills.previousGrossPaise,
      grossPaise: raBills.grossPaise,
      cgstPaise: raBills.cgstPaise,
      sgstPaise: raBills.sgstPaise,
      igstPaise: raBills.igstPaise,
      roundOffPaise: raBills.roundOffPaise,
      totalPaise: raBills.totalPaise,
      retentionPaise: raBills.retentionPaise,
      tdsPaise: raBills.tdsPaise,
      advanceRecoveryPaise: raBills.advanceRecoveryPaise,
      deductionsPaise: raBills.deductionsPaise,
      netPayablePaise: raBills.netPayablePaise,
      notes: raBills.notes,
      status: raBills.status,
      journalEntryId: raBills.journalEntryId,
      createdBy: raBills.createdBy,
      createdAt: raBills.createdAt,
      updatedAt: raBills.updatedAt,
    })
    .from(raBills)
    .innerJoin(workOrders, eq(workOrders.id, raBills.workOrderId))
    .innerJoin(parties, eq(parties.id, raBills.contractorId))
    .innerJoin(projects, eq(projects.id, raBills.projectId))
    .where(eq(raBills.id, id));
  if (!h) throw docNotFound();
  const [contractor] = await db
    .select({ name: parties.name, gstin: parties.gstin, pan: parties.pan, stateCode: parties.stateCode, phone: parties.phone, address: parties.address, bank: parties.bank })
    .from(parties)
    .where(eq(parties.id, h.contractorId));
  const [site] = await db.select({ code: projects.code, name: projects.name, siteAddress: projects.siteAddress, stateCode: projects.stateCode }).from(projects).where(eq(projects.id, h.projectId));
  const lineRows = await db
    .select({ line: raBillLines, contractQty: workOrderItems.qty, measureType: workOrderItems.measureType })
    .from(raBillLines)
    .innerJoin(workOrderItems, eq(workOrderItems.id, raBillLines.woItemId))
    .where(eq(raBillLines.raBillId, id))
    .orderBy(asc(raBillLines.lineNo));
  const lines = lineRows.map(({ line: l, contractQty, measureType }) => ({
    lineNo: l.lineNo,
    woItemId: l.woItemId,
    description: l.description,
    uom: l.uom,
    measureType,
    ratePaise: l.ratePaise,
    gstBps: l.gstBps,
    contractQty: qtyOut(contractQty)!,
    prevQty: qtyOut(l.prevQty)!,
    thisQty: qtyOut(l.thisQty)!,
    cumulativeQty: milliToQty(qtyToMilli(l.prevQty) + qtyToMilli(l.thisQty)),
    taxablePaise: l.taxablePaise,
    cgstPaise: l.cgstPaise,
    sgstPaise: l.sgstPaise,
    igstPaise: l.igstPaise,
  }));
  const deductions = await db.select().from(raBillDeductions).where(eq(raBillDeductions.raBillId, id)).orderBy(asc(raBillDeductions.lineNo));
  const measurements = await db
    .select({ id: measurementBooks.id, docNo: measurementBooks.docNo, mbDate: measurementBooks.mbDate })
    .from(measurementBooks)
    .where(eq(measurementBooks.raBillId, id))
    .orderBy(asc(measurementBooks.mbDate));
  return {
    ...h,
    tdsLimitNote: await raTdsLimitNote(db, h),
    contractor: contractor!,
    site: site!,
    lines,
    deductions: deductions.map((d) => ({ lineNo: d.lineNo, kind: d.kind, reason: d.reason, amountPaise: d.amountPaise, recoveryId: d.recoveryId })),
    measurements,
    cumulativeGrossPaise: h.previousGrossPaise + h.grossPaise,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type RaBillDetail = Awaited<ReturnType<typeof getRaBill>>;

/**
 * Pass 12, 4.5: the note on a 194C bill against the limits in Settings (a warning only; the bill
 * deducts at the section's rate). The year's total is the gross of the contractor's other posted
 * RA bills in the bill date's financial year, up to its date, plus this one.
 */
export async function raTdsLimitNote(db: DbOrTx, b: { id?: string | null; contractorId: string; billDate: string; tdsSection?: string | null; grossPaise: number }): Promise<string | null> {
  if (!b.tdsSection?.startsWith('194C')) return null;
  const [single, year] = await Promise.all([
    getSetting<number | null>(db, 'tds.194c_single_limit_paise').catch(() => null),
    getSetting<number | null>(db, 'tds.194c_year_limit_paise').catch(() => null),
  ]);
  if (single == null || year == null) return null;
  const [row] = await db
    .select({ v: sql<number>`coalesce(sum(${raBills.grossPaise}), 0)::bigint`.mapWith(Number) })
    .from(raBills)
    .where(and(eq(raBills.contractorId, b.contractorId), eq(raBills.status, 'posted'), eq(raBills.fy, fyOf(b.billDate)), lte(raBills.billDate, b.billDate), b.id ? ne(raBills.id, b.id) : undefined));
  return tdsLimitNote({ section: b.tdsSection, billGrossPaise: b.grossPaise, yearGrossPaise: row?.v ?? 0, singleLimitPaise: single, yearLimitPaise: year });
}


export async function listRaBills(db: DbOrTx, f: { status?: DocStatus; workOrderId?: string; contractorId?: string; projectId?: string }) {
  const conds: Array<SQL | undefined> = [
    f.status ? eq(raBills.status, f.status) : undefined,
    f.workOrderId ? eq(raBills.workOrderId, f.workOrderId) : undefined,
    f.contractorId ? eq(raBills.contractorId, f.contractorId) : undefined,
    f.projectId ? eq(raBills.projectId, f.projectId) : undefined,
  ];
  return db
    .select({
      id: raBills.id,
      docNo: raBills.docNo,
      raSeq: raBills.raSeq,
      workOrderId: raBills.workOrderId,
      woNo: workOrders.docNo,
      woTitle: workOrders.title,
      contractorId: raBills.contractorId,
      contractorName: parties.name,
      projectId: raBills.projectId,
      projectCode: projects.code,
      billDate: raBills.billDate,
      grossPaise: raBills.grossPaise,
      totalPaise: raBills.totalPaise,
      retentionPaise: raBills.retentionPaise,
      deductionsPaise: raBills.deductionsPaise,
      netPayablePaise: raBills.netPayablePaise,
      status: raBills.status,
      createdBy: raBills.createdBy,
      createdAt: raBills.createdAt,
    })
    .from(raBills)
    .innerJoin(workOrders, eq(workOrders.id, raBills.workOrderId))
    .innerJoin(parties, eq(parties.id, raBills.contractorId))
    .innerJoin(projects, eq(projects.id, raBills.projectId))
    .where(and(...conds))
    .orderBy(desc(raBills.billDate), desc(raBills.createdAt));
}

const snapshot = (b: RaBillDetail) => omit(b, ['attachments', 'history']);

export async function createRaBill(tx: Tx, input: RaBillCreate, actor: Actor, audit: AuditInfo = {}) {
  // Serialises bills of one work order (sequence and the measurement sheets they take).
  await tx.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.id, input.workOrderId)).for('update');
  const [open] = await tx
    .select({ id: raBills.id })
    .from(raBills)
    .where(and(eq(raBills.workOrderId, input.workOrderId), inArray(raBills.status, ['draft', 'submitted', 'verified'])))
    .limit(1);
  if (open) throw openBillExists();
  await lockRecoveryReservations(tx, input.deductions);
  const p = await prepareRa(tx, input);
  const [seq] = await tx
    .select({ n: sql<number>`coalesce(max(${raBills.raSeq}), 0)::int` })
    .from(raBills)
    .where(and(eq(raBills.workOrderId, input.workOrderId), or(ne(raBills.status, 'cancelled'), sql`${raBills.docNo} is not null`)));
  let id: string;
  try {
    const [row] = await tx.insert(raBills).values({ ...p.header, raSeq: (seq?.n ?? 0) + 1, createdBy: actor.id }).returning({ id: raBills.id });
    id = row!.id;
  } catch (err) {
    if (isUniqueViolation(err, OPEN_BILL_INDEX)) throw openBillExists();
    throw err;
  }
  await writeChildren(tx, id, p);
  const after = await getRaBill(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'ra_bills', entityId: id, after: snapshot(after) });
  return after;
}

function asInput(b: RaBillDetail): RaBillCreate {
  return {
    workOrderId: b.workOrderId,
    billDate: b.billDate,
    // A posting date equal to the bill date is the default: it follows the bill date when that is edited.
    postingDate: b.postingDate === b.billDate ? null : b.postingDate,
    contractorBillNo: b.contractorBillNo,
    advanceRecoveryPaise: b.advanceRecoveryPaise,
    deductions: b.deductions.map((d) => ({ kind: d.kind, reason: d.reason, amountPaise: d.amountPaise, recoveryId: d.recoveryId })),
    notes: b.notes,
  };
}

/** Edits a draft bill (creator only). Measurements are collected again for the (new) bill date. */
export async function updateRaBill(tx: Tx, id: string, patch: RaBillPatch, actor: Actor, audit: AuditInfo = {}, expectedRevision?: string) {
  // Refreshing a draft can claim newly verified sheets. Serialize those claims
  // with measurement cancellation, using the same WO -> RA -> MB order as creation.
  const [reference] = await tx.select({ workOrderId: raBills.workOrderId }).from(raBills).where(eq(raBills.id, id));
  if (!reference) throw docNotFound();
  await tx.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.id, reference.workOrderId)).for('update');
  const [locked] = await tx.select().from(raBills).where(eq(raBills.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} RA bill cannot be edited`);
  if (locked.createdBy !== actor.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft RA bill');
  const before = await getRaBill(tx, id);
  // A changed bill date or deductions re-default the advance unless one is given.
  const merged = raBillCreateSchema.parse({ ...asInput(before), advanceRecoveryPaise: undefined, ...patch });
  await lockRecoveryReservations(tx, merged.deductions);
  const p = await prepareRa(tx, merged, { billId: id });
  assertRevision(locked.updatedAt, expectedRevision);
  await postingDateAware(tx);
  await tx.update(raBills).set({ ...p.header, updatedAt: nextRevision(raBills.updatedAt) }).where(eq(raBills.id, id));
  await writeChildren(tx, id, p);
  const after = await getRaBill(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'ra_bills', entityId: id, before: snapshot(before), after: snapshot(after) });
  return after;
}

/**
 * Journal lines of an RA bill: Dr 5300 Sub-contractor Charges (project) with the GST input
 * credit beside it (Dr 1170/1171/1172) when the project allows ITC, else the GST is part of the
 * cost; Cr 2110 the contractor (net payable), Cr 2150 retention, Cr 2140 TDS (all tagged with
 * the contractor), Cr 1140 the advance recovered, Cr 5310 recoveries (the bill's project, or for a
 * site recovery the project that bore the wastage); 5900 round off
 * on whichever side balances.
 */
export async function raJournalLines(db: DbOrTx, b: RaBillDetail): Promise<PostLine[]> {
  const id = async (code: string) => (await systemAccount(db, code)).id;
  const party = b.contractorId;
  const project = b.projectId;
  const gst = b.cgstPaise + b.sgstPaise + b.igstPaise;
  const out: PostLine[] = [{ accountId: await id(SUBCONTRACT_ACCOUNT), projectId: project, debitPaise: b.grossPaise + (b.itcEligible ? 0 : gst) }];
  if (b.itcEligible) {
    for (const [code, amount] of [['1170', b.cgstPaise], ['1171', b.sgstPaise], ['1172', b.igstPaise]] as const) {
      if (amount > 0) out.push({ accountId: await id(code), debitPaise: amount });
    }
  }
  if (b.roundOffPaise > 0) out.push({ accountId: await id('5900'), debitPaise: b.roundOffPaise });
  if (b.roundOffPaise < 0) out.push({ accountId: await id('5900'), creditPaise: -b.roundOffPaise });
  if (b.netPayablePaise > 0) out.push({ accountId: await id('2110'), partyId: party, projectId: project, creditPaise: b.netPayablePaise });
  if (b.retentionPaise > 0) out.push({ accountId: await id(RETENTION_PAYABLE_ACCOUNT), partyId: party, projectId: project, creditPaise: b.retentionPaise });
  if (b.tdsPaise > 0) out.push({ accountId: await id('2140'), partyId: party, creditPaise: b.tdsPaise });
  if (b.advanceRecoveryPaise > 0) out.push({ accountId: await id(CONTRACTOR_ADVANCES_ACCOUNT), partyId: party, projectId: project, creditPaise: b.advanceRecoveryPaise });
  if (b.deductionsPaise > 0) {
    // A site recovery is credited to the project that bore the wastage or the lost tool.
    const recs = await recoveriesByIds(db, b.deductions.flatMap((d) => (d.recoveryId ? [d.recoveryId] : [])));
    const byProject = new Map<string, number>();
    for (const d of b.deductions) {
      const p = (d.recoveryId && recs.get(d.recoveryId)?.projectId) || project;
      byProject.set(p, (byProject.get(p) ?? 0) + d.amountPaise);
    }
    const recoveries = await id(CONTRACTOR_RECOVERIES_ACCOUNT);
    for (const [p, amount] of byProject) out.push({ accountId: recoveries, partyId: party, projectId: p, creditPaise: amount });
  }
  return out;
}

/**
 * Bills of one contractor on different work orders can all be pending at once, each judged
 * against the same 1140 balance at submit. Approval locks the contractor's party row (so their
 * bills post one at a time) and checks the advance again against the ledger as it now stands,
 * and against what the work order's own advance still has to recover.
 */
async function recheckAdvance(tx: Tx, b: RaBillDetail): Promise<void> {
  await tx.select({ id: parties.id }).from(parties).where(eq(parties.id, b.contractorId)).for('update');
  const onLedger = Math.max(0, await partyBalance(tx, CONTRACTOR_ADVANCES_ACCOUNT, b.contractorId));
  if (b.advanceRecoveryPaise > onLedger) {
    throw new DomainError('ADVANCE_NOT_PAID', 422, `The contractor's advance ledger (1140) now shows only ${formatINR(onLedger)} to recover; send the bill back and reduce its advance recovery`);
  }
  const [wo] = await tx.select({ advancePaise: workOrders.advancePaise }).from(workOrders).where(eq(workOrders.id, b.workOrderId));
  const outstanding = Math.max(0, wo!.advancePaise + (await openingApplied(tx, b.workOrderId)).appliedPaise - (await advanceRecovered(tx, b.workOrderId, b.id)));
  if (b.advanceRecoveryPaise > outstanding) {
    throw new DomainError('ADVANCE_EXCEEDS_OUTSTANDING', 422, `Only ${formatINR(outstanding)} of the work order's advance is still to be recovered`);
  }
}

type RaDoc = WorkflowDoc & { workOrderId: string; raSeq: number };

const docColumns = {
  id: raBills.id,
  status: raBills.status,
  // Pass 11, 3.8: the workflow's period checks and a cancellation's reversal go by the posting date.
  date: raBills.postingDate,
  projectId: raBills.projectId,
  createdBy: raBills.createdBy,
  journalEntryId: raBills.journalEntryId,
  workOrderId: raBills.workOrderId,
  raSeq: raBills.raSeq,
};

registerDocType<RaDoc>(DOC_TYPE, {
  table: raBills,
  postsToLedger: true,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(raBills).where(eq(raBills.id, id));
    return r ?? null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(raBills).where(eq(raBills.id, id)).for('update');
    return r ?? null;
  },
  /** Re-checks the bill on the sheets it holds (amounts, advance and TDS from today's settings). */
  async beforeSubmit(tx, doc) {
    const b = await getRaBill(tx, doc.id);
    await lockRecoveryReservations(tx, b.deductions);
    const p = await prepareRa(tx, asInput(b), { billId: doc.id, held: true });
    await postingDateAware(tx);
    await tx.update(raBills).set({ ...p.header, updatedAt: nextRevision(raBills.updatedAt) }).where(eq(raBills.id, doc.id));
    await writeChildren(tx, doc.id, p);
    // A registered contractor's tax invoice number is how its GSTR-1 (and our GSTR-2B) report it.
    if (p.header.gstRegistered && !b.contractorBillNo?.trim()) {
      throw new DomainError('CONTRACTOR_BILL_NO_REQUIRED', 422, "Enter the contractor's tax invoice number: the GSTR-2B match of the input credit needs it");
    }
  },
  // A failure can arrive after measurement verification or bill submission, so recheck here.
  // Measurement sheets do not name a stage, so the bill pays for the stages marked done.
  // Only failures that concern this work order hold it (code check 14 Dec, I-1).
  async beforeApprove(tx, doc) {
    const [wo] = await tx.select({ id: workOrders.id, projectId: workOrders.projectId, contractorId: workOrders.contractorId })
      .from(workOrders).where(eq(workOrders.id, doc.workOrderId));
    // Re-review N-1: an opening approved since the bill was entered may hold the contractor's bill.
    const [own] = await tx.select({ contractorBillNo: raBills.contractorBillNo, billDate: raBills.billDate }).from(raBills).where(eq(raBills.id, doc.id));
    await lockOpeningShared(tx);
    await assertBillNotInOpening(tx, wo!.contractorId, own!.contractorBillNo, own!.billDate);
    const stages = await tx.select({ name: workOrderMilestones.name }).from(workOrderMilestones)
      .where(and(eq(workOrderMilestones.workOrderId, doc.workOrderId), eq(workOrderMilestones.status, 'achieved')));
    await assertWorkOrderQuality(tx, wo!, stages.map((s) => s.name));
  },
  /** Posts the bill and marks the site recoveries it deducts as recovered (same transaction). */
  async post(tx, doc, actor) {
    const b = await getRaBill(tx, doc.id);
    if (b.advanceRecoveryPaise > 0) await recheckAdvance(tx, b);
    const posted = await postEntry(
      tx,
      {
        date: b.postingDate,
        narration: `RA bill ${b.raSeq} of ${b.contractorName} on ${b.woNo ?? 'work order'} (${b.woTitle})${b.contractorBillNo ? `, their bill ${b.contractorBillNo}` : ''}`,
        sourceType: DOC_TYPE,
        sourceId: b.id,
        prefix: RA_BILL_PREFIX,
        lines: await raJournalLines(tx, b),
      },
      actor,
    );
    const recoveryIds = b.deductions.flatMap((d) => (d.recoveryId ? [d.recoveryId] : []));
    await settleRaBillRecoveries(tx, { id: b.id, docNo: posted.entryNo, billDate: b.billDate, recoveryIds }, actor);
    return posted;
  },
  /**
   * Cancel reverses the posting, only on the latest bill of the work order (later bills carry
   * its quantities as "previous"): LATER_RA_BILL_EXISTS otherwise.
   */
  async cancel(tx, doc, actor, reason) {
    const [later] = await tx
      .select({ id: raBills.id })
      .from(raBills)
      .where(and(eq(raBills.workOrderId, doc.workOrderId), gt(raBills.raSeq, doc.raSeq), ne(raBills.status, 'cancelled')))
      .limit(1);
    if (later) throw new DomainError('LATER_RA_BILL_EXISTS', 409, 'A later RA bill exists on this work order; cancel that one first');
    await assertNoPaymentWaiting(tx, 'ra_bill', doc.id);
    if (!doc.journalEntryId) throw new Error(`Posted RA bill ${doc.id} has no journal entry`);
    await reverseEntry(tx, doc.journalEntryId, { date: todayIst() < doc.date ? doc.date : todayIst(), reason }, actor);
    // The deduction is reversed with the entry, so the site recoveries it settled are open again.
    await reopenRaBillRecoveries(tx, doc.id, actor);
  },
  /** A discarded or cancelled bill lets go of its measurement sheets, so they can be billed again. */
  async onCancelled(tx, doc) {
    await tx.update(measurementBooks).set({ raBillId: null, updatedAt: new Date() }).where(eq(measurementBooks.raBillId, doc.id));
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: raBills.id,
        status: raBills.status,
        date: raBills.billDate,
        amountPaise: raBills.totalPaise,
        narration: sql<string>`${parties.name} || ' RA bill ' || ${raBills.raSeq} || ' on ' || coalesce(${workOrders.docNo}, ${workOrders.title})`,
        projectId: raBills.projectId,
        createdBy: raBills.createdBy,
        createdAt: raBills.createdAt,
      })
      .from(raBills)
      .innerJoin(parties, eq(parties.id, raBills.contractorId))
      .innerJoin(workOrders, eq(workOrders.id, raBills.workOrderId))
      .where(inArray(raBills.status, statuses));
  },
});

/** RA bills: ra_bills.create roles draft them; the office reads and acts through the workflow. Never supervisors. */
export async function raBillRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const writers = [app.authenticate, requirePermission('ra_bills.create')];

  /** What a new bill on the order would hold today (or at ?billDate): lines, amounts and advance limits. */
  app.get('/api/work-orders/:id/ra-preview', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { billDate } = previewQuery.parse(req.query);
    const p = await prepareRa(app.db, { workOrderId: id, billDate: billDate ?? todayIst(), deductions: [] }, { preview: true });
    const contract = new Map((await app.db.select({ id: workOrderItems.id, qty: workOrderItems.qty }).from(workOrderItems).where(eq(workOrderItems.workOrderId, id))).map((i) => [i.id, i.qty]));
    const sheets = await app.db
      .select({ id: measurementBooks.id, docNo: measurementBooks.docNo, mbDate: measurementBooks.mbDate })
      .from(measurementBooks)
      .where(inArray(measurementBooks.id, p.mbIds))
      .orderBy(asc(measurementBooks.mbDate));
    return {
      ...p.header,
      tdsLimitNote: await raTdsLimitNote(app.db, p.header),
      lines: p.lines.map((l) => ({
        ...l,
        contractQty: qtyOut(contract.get(l.woItemId) ?? '0')!,
        cumulativeQty: milliToQty(qtyToMilli(l.prevQty) + qtyToMilli(l.thisQty)),
      })),
      measurements: sheets,
      advance: p.advance,
      materialCheck: await materialCheck(app.db, { id, projectId: p.header.projectId, contractorId: p.header.contractorId }, p.header.billDate),
    };
  });

  app.get('/api/ra-bills', { preHandler: office }, async (req) => {
    const rows = await listRaBills(app.db, listQuery.parse(req.query));
    // Pass 8, 3.5: paid, part paid or unpaid on each approved bill (first in, first out over the contractor's bills).
    const paid = await payStatuses(app.db, rows.map((r) => ({ id: r.id, status: r.status, payablePaise: r.netPayablePaise ?? 0, partyId: r.contractorId })));
    return rows.map((r) => ({ ...r, payStatus: paid.get(r.id) ?? null }));
  });

  /** Pass 8, 3.5: what is paid and open on an RA bill, and what Pay would pay now (as purchase bills, 1.2). */
  app.get('/api/ra-bills/:id/payable', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    return payableFor(app.db, 'ra_bill', id);
  });

  /** Pass 8, 3.5: drafts a payment voucher for what can be paid on the RA bill now. */
  app.post('/api/ra-bills/:id/pay', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = payablePaySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const voucher = await app.db.transaction((tx) => draftPayablePayment(tx, 'ra_bill', id, body, actor, audit));
    return reply.status(201).send(await withPeople(app.db, voucher));
  });

  /** Material against the norm for a saved bill (a draft being edited), at its bill date (Pass 7 review M-8). */
  app.get('/api/ra-bills/:id/material-check', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [bill] = await app.db
      .select({ workOrderId: raBills.workOrderId, projectId: raBills.projectId, contractorId: raBills.contractorId, billDate: raBills.billDate })
      .from(raBills)
      .where(eq(raBills.id, id));
    if (!bill) throw docNotFound();
    return materialCheck(app.db, { id: bill.workOrderId, projectId: bill.projectId, contractorId: bill.contractorId }, bill.billDate);
  });

  app.get('/api/ra-bills/:id', { preHandler: office }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return app.db.transaction(async tx => {
      const def = getDocType(DOC_TYPE);
      const doc = await def.load(tx, id);
      if (!doc) throw docNotFound();
      assertCanRead(def, req.user, doc);
      return withPeople(tx, await getRaBill(tx, id));
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.post('/api/ra-bills', { preHandler: writers }, async (req, reply) => {
    const body = raBillCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction(async tx => withPeople(tx, await createRaBill(tx, body, actor, audit)));
    return reply.status(201).send(created);
  });

  app.patch('/api/ra-bills/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = raBillPatchSchema.parse(req.body);
    const expectedRevision = req.headers['if-match'] === undefined ? undefined : ifMatchRevision.parse(req.headers['if-match']);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async tx => withPeople(tx, await updateRaBill(tx, id, patch, actor, audit, expectedRevision)));
  });

  app.post('/api/ra-bills/:id/:action', { preHandler: office }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const expectedRevision = action === 'submit' && req.headers['if-match'] !== undefined
      ? ifMatchRevision.parse(req.headers['if-match']) : undefined;
    const { actor, audit } = actorAndAudit(req);
    if (!(await getDocType(DOC_TYPE).load(app.db, id))) throw docNotFound();
    return app.db.transaction(async (tx) => {
      let openedRevision: Date | undefined;
      if (expectedRevision !== undefined) {
        const [locked] = await tx.select().from(raBills).where(eq(raBills.id, id)).for('update');
        if (!locked) throw docNotFound();
        openedRevision = locked.updatedAt;
      }
      // Retain workflow permissions, states and ordinary submit validation precedence.
      // Any stale conditional submit rolls back its entire recalculation and holds.
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { audit });
      if (openedRevision) assertRevision(openedRevision, expectedRevision);
      return withPeople(tx, await getRaBill(tx, id));
    });
  });
}
