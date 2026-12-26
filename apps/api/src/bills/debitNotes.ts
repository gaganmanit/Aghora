import { and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import {
  computeLine,
  DEBIT_NOTE_PREFIX,
  debitNoteCreateSchema,
  ERROR_MESSAGES,
  MATERIALS_ACCOUNT,
  milliToQty,
  normalizeBillNo,
  qtyToMilli,
  qtyValuePaise,
  SITE_STOCK_ACCOUNT,
  trimQty,
  type DebitNoteCreate,
  type DebitNotePatch,
  type DocStatus,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, reverseEntry, type Actor, type PostLine } from '../accounting/posting.js';
import { docNotFound, historyOf, registerDocType, todayIst, type DocSummary, type WorkflowDoc } from '../approvals/workflow.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { debitNoteLines, debitNotes, purchaseBillLines, purchaseBills } from '../db/schema/bills.js';
import { parties } from '../db/schema/masters.js';
import { items, purchaseOrderLines, stockMovements } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { lockStock, stockBalance } from '../procurement/stock.js';
import { pick } from './common.js';

const DOC_TYPE = 'debit_note';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

interface PreparedNote {
  header: Omit<typeof debitNotes.$inferInsert, 'id' | 'createdBy' | 'status'>;
  lines: Array<Omit<typeof debitNoteLines.$inferInsert, 'id' | 'debitNoteId'>>;
}

/**
 * Checks a note against its bill and works out its amounts: the bill is posted
 * (DEBIT_NOTE_BILL_NOT_POSTED), the note not dated before it (BAD_DATE) or after today
 * (FUTURE_DATE), each line one of the
 * bill's, and what all live notes take from a line (quantity and taxable value) stays within
 * what the line billed (DEBIT_NOTE_EXCEEDS_BILL). A returned quantity is valued at the bill
 * rate; GST follows the bill line's rate and the bill's place of supply.
 */
async function prepareNote(db: DbOrTx, input: DebitNoteCreate, selfId?: string): Promise<PreparedNote> {
  // Lock the bill: it cannot be cancelled while a note against it is being written, and two
  // notes against it are written one after the other, so together they stay within the bill.
  const [bill] = await db.select().from(purchaseBills).where(eq(purchaseBills.id, input.billId)).for('update');
  if (!bill) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown bill');
  if (bill.status !== 'posted') throw new DomainError('DEBIT_NOTE_BILL_NOT_POSTED', 422, ERROR_MESSAGES.DEBIT_NOTE_BILL_NOT_POSTED);
  if (input.date < bill.billDate) throw new DomainError('BAD_DATE', 422, `A debit note cannot be dated before its bill (${bill.billDate})`);
  if (input.date > todayIst()) throw new DomainError('FUTURE_DATE', 422, ERROR_MESSAGES.DEBIT_NOTE_FUTURE_DATE);
  const billLines = new Map(
    (await db.select().from(purchaseBillLines).where(eq(purchaseBillLines.billId, bill.id))).map((l) => [l.id, l]),
  );
  const taken = await takenByLine(db, input.lines.map((l) => l.billLineId), selfId);
  const lines = input.lines.map((l) => {
    const line = billLines.get(l.billLineId);
    if (!line) throw new DomainError('BAD_BILL_LINE', 422, 'A line is not from this bill');
    const name = `Line ${line.lineNo}`;
    const tax = l.qty !== undefined
      ? computeLine({ qty: l.qty, ratePaise: line.ratePaise, gstBps: line.gstBps, interState: bill.interState })
      : computeLine({ qty: '1', ratePaise: l.taxablePaise!, gstBps: line.gstBps, interState: bill.interState });
    const before = taken.get(line.id) ?? { qtyMilli: 0n, taxablePaise: 0 };
    const qtyMilli = l.qty !== undefined ? qtyToMilli(l.qty) : 0n;
    if (before.qtyMilli + qtyMilli > qtyToMilli(line.qty) || before.taxablePaise + tax.taxablePaise > line.taxablePaise) {
      throw new DomainError('DEBIT_NOTE_EXCEEDS_BILL', 422, ERROR_MESSAGES.DEBIT_NOTE_EXCEEDS_BILL(name));
    }
    return { billLineId: line.id, qty: l.qty !== undefined ? milliToQty(qtyMilli) : null, ...tax };
  });
  const sum = (k: 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise') => lines.reduce((s, l) => s + l[k], 0);
  const header = {
    billId: bill.id,
    partyId: bill.partyId,
    projectId: bill.projectId,
    date: input.date,
    reason: input.reason,
    supplierNoteNo: input.supplierNoteNo ?? null,
    supplierNoteNoNorm: input.supplierNoteNo ? normalizeBillNo(input.supplierNoteNo) : null,
    supplierNoteDate: input.supplierNoteDate ?? null,
    interState: bill.interState,
    taxablePaise: sum('taxablePaise'),
    cgstPaise: sum('cgstPaise'),
    sgstPaise: sum('sgstPaise'),
    igstPaise: sum('igstPaise'),
    totalPaise: 0,
  };
  header.totalPaise = header.taxablePaise + header.cgstPaise + header.sgstPaise + header.igstPaise;
  return { header, lines };
}

/** Quantity and taxable value that live notes (all but cancelled, leaving out `selfId`) take per bill line. */
async function takenByLine(db: DbOrTx, billLineIds: string[], selfId?: string) {
  if (billLineIds.length === 0) return new Map<string, { qtyMilli: bigint; taxablePaise: number }>();
  const rows = await db
    .select({
      billLineId: debitNoteLines.billLineId,
      qty: sql<string>`coalesce(sum(${debitNoteLines.qty}), 0)::text`,
      taxable: sql<string>`sum(${debitNoteLines.taxablePaise})::text`,
    })
    .from(debitNoteLines)
    .innerJoin(debitNotes, eq(debitNotes.id, debitNoteLines.debitNoteId))
    .where(and(inArray(debitNoteLines.billLineId, billLineIds), ne(debitNotes.status, 'cancelled'), selfId ? ne(debitNotes.id, selfId) : undefined))
    .groupBy(debitNoteLines.billLineId);
  return new Map(rows.map((r) => [r.billLineId, { qtyMilli: qtyToMilli(r.qty), taxablePaise: Number(r.taxable) }]));
}

const headerColumns = {
  id: debitNotes.id,
  billId: debitNotes.billId,
  billNo: purchaseBills.billNo,
  billDocNo: purchaseBills.docNo,
  partyId: debitNotes.partyId,
  partyName: parties.name,
  partyGstin: parties.gstin,
  projectId: debitNotes.projectId,
  date: debitNotes.date,
  reason: debitNotes.reason,
  supplierNoteNo: debitNotes.supplierNoteNo,
  supplierNoteDate: debitNotes.supplierNoteDate,
  interState: debitNotes.interState,
  taxablePaise: debitNotes.taxablePaise,
  cgstPaise: debitNotes.cgstPaise,
  sgstPaise: debitNotes.sgstPaise,
  igstPaise: debitNotes.igstPaise,
  totalPaise: debitNotes.totalPaise,
  status: debitNotes.status,
  docNo: debitNotes.docNo,
  journalEntryId: debitNotes.journalEntryId,
  createdBy: debitNotes.createdBy,
  createdAt: debitNotes.createdAt,
  updatedAt: debitNotes.updatedAt,
};

/**
 * Review I-2: the supplier's credit note (number and date) is needed only when the note carries
 * GST and the supplier has a GSTIN. An unregistered supplier issues no GST credit note, and a
 * nil-tax note has nothing to match in GSTR-2B, so asking for one would invent a tax reference.
 */
export function supplierNoteNeeded(n: { partyGstin: string | null; cgstPaise: number; sgstPaise: number; igstPaise: number }): boolean {
  return !!n.partyGstin && n.cgstPaise + n.sgstPaise + n.igstPaise > 0;
}

/** A note with its lines (and the bill line each takes from) and its workflow history. */
export async function getDebitNote(db: DbOrTx, id: string) {
  const [note] = await db
    .select(headerColumns)
    .from(debitNotes)
    .innerJoin(purchaseBills, eq(purchaseBills.id, debitNotes.billId))
    .innerJoin(parties, eq(parties.id, debitNotes.partyId))
    .where(eq(debitNotes.id, id));
  if (!note) throw docNotFound();
  const lines = await db
    .select({
      id: debitNoteLines.id,
      billLineId: debitNoteLines.billLineId,
      lineNo: purchaseBillLines.lineNo,
      description: purchaseBillLines.description,
      unit: purchaseBillLines.unit,
      ratePaise: purchaseBillLines.ratePaise,
      gstBps: purchaseBillLines.gstBps,
      qty: debitNoteLines.qty,
      taxablePaise: debitNoteLines.taxablePaise,
      cgstPaise: debitNoteLines.cgstPaise,
      sgstPaise: debitNoteLines.sgstPaise,
      igstPaise: debitNoteLines.igstPaise,
    })
    .from(debitNoteLines)
    .innerJoin(purchaseBillLines, eq(purchaseBillLines.id, debitNoteLines.billLineId))
    .where(eq(debitNoteLines.debitNoteId, id))
    .orderBy(asc(purchaseBillLines.lineNo));
  return {
    ...note,
    supplierNoteNeeded: supplierNoteNeeded(note),
    lines: lines.map((l) => ({ ...l, qty: l.qty === null ? null : milliToQty(qtyToMilli(l.qty)) })),
    tdsNote: ERROR_MESSAGES.DEBIT_NOTE_TDS,
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type DebitNoteDetail = Awaited<ReturnType<typeof getDebitNote>>;

/** Notes without lines, newest first; `billId` limits them to one bill, `projectIds` to those projects. */
export async function listDebitNotes(db: DbOrTx, filter: { status?: DocStatus; projectIds?: string[]; billId?: string }) {
  if (filter.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    filter.status ? eq(debitNotes.status, filter.status) : undefined,
    filter.projectIds ? inArray(debitNotes.projectId, filter.projectIds) : undefined,
    filter.billId ? eq(debitNotes.billId, filter.billId) : undefined,
  ];
  return db
    .select(headerColumns)
    .from(debitNotes)
    .innerJoin(purchaseBills, eq(purchaseBills.id, debitNotes.billId))
    .innerJoin(parties, eq(parties.id, debitNotes.partyId))
    .where(and(...conds))
    .orderBy(desc(debitNotes.date), desc(debitNotes.createdAt));
}

const VIEW_HEADER = ['id', 'billId', 'billNo', 'billDocNo', 'partyId', 'partyName', 'projectId', 'date', 'reason', 'status', 'docNo', 'createdBy', 'createdAt', 'updatedAt'] as const;

/** A note as a supervisor sees it: what went back, no money. */
export function noteWithoutMoney(note: DebitNoteDetail) {
  return { ...pick(note, VIEW_HEADER), lines: note.lines.map((l) => pick(l, ['lineNo', 'description', 'unit', 'qty'])), history: note.history };
}
export function noteSummaryWithoutMoney(row: Awaited<ReturnType<typeof listDebitNotes>>[number]) {
  return pick(row, VIEW_HEADER);
}

const snapshot = ({ history: _h, ...rest }: DebitNoteDetail) => rest;

async function saveLines(tx: Tx, id: string, prepared: PreparedNote) {
  await tx.delete(debitNoteLines).where(eq(debitNoteLines.debitNoteId, id));
  await tx.insert(debitNoteLines).values(prepared.lines.map((l) => ({ ...l, debitNoteId: id })));
}

/** Creates a draft note against a posted bill. */
export async function createDebitNote(tx: Tx, input: DebitNoteCreate, actor: Actor, audit: AuditInfo = {}): Promise<DebitNoteDetail> {
  const prepared = await prepareNote(tx, input);
  const [row] = await tx.insert(debitNotes).values({ ...prepared.header, createdBy: actor.id }).returning({ id: debitNotes.id });
  await saveLines(tx, row!.id, prepared);
  const after = await getDebitNote(tx, row!.id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'debit_notes', entityId: row!.id, after: snapshot(after) });
  return after;
}

const asInput = (n: DebitNoteDetail): DebitNoteCreate => ({
  billId: n.billId,
  date: n.date,
  reason: n.reason,
  supplierNoteNo: n.supplierNoteNo,
  supplierNoteDate: n.supplierNoteDate,
  lines: n.lines.map((l) => (l.qty !== null ? { billLineId: l.billLineId, qty: l.qty } : { billLineId: l.billLineId, taxablePaise: l.taxablePaise })),
});

/** Edits a draft note (its creator only); `lines` replaces all lines. */
export async function updateDebitNote(tx: Tx, id: string, patch: DebitNotePatch, actor: Actor, audit: AuditInfo = {}): Promise<DebitNoteDetail> {
  const [locked] = await tx.select().from(debitNotes).where(eq(debitNotes.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} debit note cannot be edited`);
  if (locked.createdBy !== actor.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft debit note');
  const before = await getDebitNote(tx, id);
  const merged = debitNoteCreateSchema.parse({ ...asInput(before), ...patch });
  const prepared = await prepareNote(tx, merged, id);
  await tx.update(debitNotes).set({ ...prepared.header, updatedAt: new Date() }).where(eq(debitNotes.id, id));
  await saveLines(tx, id, prepared);
  const after = await getDebitNote(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'debit_notes', entityId: id, before: snapshot(before), after: snapshot(after) });
  return after;
}

/** Goods a note takes back out of site stock: its lines with a quantity on a purchase-order line. */
async function returnedGoods(db: DbOrTx, noteId: string) {
  return db
    .select({ itemId: purchaseOrderLines.itemId, itemName: items.name, uom: items.uom, qty: debitNoteLines.qty, ratePaise: purchaseOrderLines.ratePaise })
    .from(debitNoteLines)
    .innerJoin(purchaseBillLines, eq(purchaseBillLines.id, debitNoteLines.billLineId))
    .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, purchaseBillLines.poLineId))
    .innerJoin(items, eq(items.id, purchaseOrderLines.itemId))
    .where(and(eq(debitNoteLines.debitNoteId, noteId), sql`${debitNoteLines.qty} is not null`))
    .orderBy(asc(purchaseOrderLines.itemId));
}

/**
 * Journal lines of a note, the bill's in reverse: Dr 2110 the supplier for the total; Cr each
 * bill line's ledger for its taxable value (plus the tax when the bill took no input credit);
 * Cr 1170/1171/1172 the input GST. A purchase-order line's goods sit in site stock, so a
 * returned quantity credits 1195 Site Stock at the order rate (what the delivery put in) and
 * 5100 Materials with the rest of the bill rate, and a price claim credits 5100, as the bill's
 * variance from the order rate did.
 */
async function noteJournalLines(db: DbOrTx, note: DebitNoteDetail): Promise<PostLine[]> {
  const id = async (code: string) => (await systemAccount(db, code)).id;
  const billLines = new Map(
    (await db.select().from(purchaseBillLines).where(inArray(purchaseBillLines.id, note.lines.map((l) => l.billLineId)))).map((l) => [l.id, l]),
  );
  const poLineIds = [...billLines.values()].map((l) => l.poLineId).filter((x): x is string => !!x);
  const poRate = new Map(
    poLineIds.length
      ? (await db.select({ id: purchaseOrderLines.id, ratePaise: purchaseOrderLines.ratePaise }).from(purchaseOrderLines).where(inArray(purchaseOrderLines.id, poLineIds))).map((r) => [r.id, r.ratePaise])
      : [],
  );
  const out: PostLine[] = [{ accountId: await id('2110'), partyId: note.partyId, debitPaise: note.totalPaise }];
  const itc = { cgst: 0, sgst: 0, igst: 0 };
  for (const l of note.lines) {
    const bl = billLines.get(l.billLineId)!;
    const tax = l.cgstPaise + l.sgstPaise + l.igstPaise;
    if (bl.itcEligible) {
      itc.cgst += l.cgstPaise;
      itc.sgst += l.sgstPaise;
      itc.igst += l.igstPaise;
    }
    const projectId = bl.projectId ?? note.projectId;
    const project = projectId ? { projectId } : {};
    const untaxed = bl.itcEligible ? 0 : tax;
    if (bl.poLineId) {
      if (l.qty !== null) {
        // Stock goes out at the order rate it came in at; the bill's difference from that rate
        // went to 5100 on the bill, so it comes back from 5100 (M-1).
        const stock = qtyValuePaise(qtyToMilli(l.qty), poRate.get(bl.poLineId)!);
        if (stock > 0) out.push({ accountId: await id(SITE_STOCK_ACCOUNT), ...project, creditPaise: stock });
        const rest = l.taxablePaise - stock + untaxed;
        if (rest > 0) out.push({ accountId: await id(MATERIALS_ACCOUNT), ...project, creditPaise: rest });
        if (rest < 0) out.push({ accountId: await id(MATERIALS_ACCOUNT), ...project, debitPaise: -rest });
      } else {
        out.push({ accountId: await id(MATERIALS_ACCOUNT), ...project, creditPaise: l.taxablePaise + untaxed });
      }
      continue;
    }
    out.push({ accountId: bl.accountId, ...project, creditPaise: l.taxablePaise + untaxed });
  }
  for (const [code, amount] of [['1170', itc.cgst], ['1171', itc.sgst], ['1172', itc.igst]] as const) {
    if (amount > 0) out.push({ accountId: await id(code), creditPaise: amount });
  }
  return out;
}

/** Writes the stock movements of returned goods (out on posting, back in on cancel). */
async function moveReturnedGoods(tx: Tx, note: { id: string; docNo: string | null; projectId: string | null }, date: string, direction: -1 | 1, actor: Actor, journalEntryId: string | null) {
  const goods = await returnedGoods(tx, note.id);
  if (goods.length === 0) return;
  if (!note.projectId) throw new Error(`Debit note ${note.id} returns goods but has no project`);
  for (const g of goods) {
    await lockStock(tx, note.projectId, g.itemId);
    const want = qtyToMilli(g.qty!);
    if (direction < 0) {
      const bal = await stockBalance(tx, note.projectId, g.itemId);
      if (want > bal.qtyMilli) {
        const left = trimQty(milliToQty(bal.qtyMilli > 0n ? bal.qtyMilli : 0n));
        throw new DomainError('INSUFFICIENT_STOCK', 422, `Only ${left} ${g.uom} of ${g.itemName} is on hand at the site, so ${trimQty(milliToQty(want))} cannot go back`);
      }
    }
    await tx.insert(stockMovements).values({
      projectId: note.projectId,
      itemId: g.itemId,
      date,
      type: 'ADJUSTMENT',
      qty: milliToQty(BigInt(direction) * want),
      // At the order rate the delivery put the goods into stock at (M-1).
      unitCostPaise: g.ratePaise,
      valuePaise: direction * qtyValuePaise(want, g.ratePaise),
      sourceType: DOC_TYPE,
      sourceId: note.id,
      sourceNo: note.docNo,
      note: direction < 0 ? 'Returned to the supplier' : 'Return cancelled',
      journalEntryId,
      createdBy: actor.id,
    });
  }
}

type NoteDoc = WorkflowDoc & { docNo: string | null };

const docColumns = {
  id: debitNotes.id,
  status: debitNotes.status,
  date: debitNotes.date,
  projectId: debitNotes.projectId,
  createdBy: debitNotes.createdBy,
  journalEntryId: debitNotes.journalEntryId,
  docNo: debitNotes.docNo,
};

registerDocType<NoteDoc>(DOC_TYPE, {
  table: debitNotes,
  postsToLedger: true,
  async load(db, id) {
    const [row] = await db.select(docColumns).from(debitNotes).where(eq(debitNotes.id, id));
    return row ?? null;
  },
  async loadForUpdate(tx, id) {
    const [row] = await tx.select(docColumns).from(debitNotes).where(eq(debitNotes.id, id)).for('update');
    return row ?? null;
  },
  // Checks the note again against the bill and the other notes (and refreshes its amounts).
  async beforeSubmit(tx, doc) {
    const note = await getDebitNote(tx, doc.id);
    const prepared = await prepareNote(tx, asInput(note), doc.id);
    await tx.update(debitNotes).set(prepared.header).where(eq(debitNotes.id, doc.id));
    await saveLines(tx, doc.id, prepared);
  },
  async beforeApprove(tx, doc) {
    const note = await getDebitNote(tx, doc.id);
    // Pass 8, 1.3: GSTR-2B is matched by the supplier's credit note, so a taxed note of a
    // registered supplier needs it to post (I-2: only then).
    const prepared = await prepareNote(tx, asInput(note), doc.id);
    const taxed = { partyGstin: note.partyGstin, cgstPaise: prepared.header.cgstPaise ?? 0, sgstPaise: prepared.header.sgstPaise ?? 0, igstPaise: prepared.header.igstPaise ?? 0 };
    if (supplierNoteNeeded(taxed) && (!note.supplierNoteNo || !note.supplierNoteDate)) {
      throw new DomainError('SUPPLIER_NOTE_REQUIRED', 422, ERROR_MESSAGES.SUPPLIER_NOTE_REQUIRED);
    }
  },
  /** DN series, gapless: the entry number is the note's number. Returned goods leave site stock. */
  async post(tx, doc, actor) {
    const note = await getDebitNote(tx, doc.id);
    const posted = await postEntry(
      tx,
      {
        date: note.date,
        narration: `Debit note to ${note.partyName} on bill ${note.billNo}: ${note.reason}`,
        sourceType: DOC_TYPE,
        sourceId: note.id,
        prefix: DEBIT_NOTE_PREFIX,
        lines: await noteJournalLines(tx, note),
      },
      actor,
    );
    await moveReturnedGoods(tx, { ...note, docNo: posted.entryNo }, note.date, -1, actor, posted.entryId);
    return posted;
  },
  /** Cancel reverses the whole note: the journal entry, and returned goods back into site stock. */
  async cancel(tx, doc, actor, reason, date) {
    if (!doc.journalEntryId) throw new Error(`Posted debit note ${doc.id} has no journal entry`);
    const reversal = await reverseEntry(tx, doc.journalEntryId, { date, reason }, actor);
    const [note] = await tx.select({ id: debitNotes.id, docNo: debitNotes.docNo, projectId: debitNotes.projectId }).from(debitNotes).where(eq(debitNotes.id, doc.id));
    await moveReturnedGoods(tx, note!, date, 1, actor, reversal.entryId);
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: debitNotes.id,
        status: debitNotes.status,
        date: debitNotes.date,
        amountPaise: debitNotes.totalPaise,
        narration: sql<string>`'Debit note to ' || ${parties.name}`,
        projectId: debitNotes.projectId,
        createdBy: debitNotes.createdBy,
        createdAt: debitNotes.createdAt,
      })
      .from(debitNotes)
      .innerJoin(parties, eq(parties.id, debitNotes.partyId))
      .where(inArray(debitNotes.status, statuses));
  },
});
