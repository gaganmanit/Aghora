import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import {
  areaValuePaise,
  ERROR_MESSAGES,
  formatINR,
  gstOn,
  milliToQty,
  qtyToMilli,
  salesInvoiceAmounts,
  splitByAmount,
  worksFinalFigures,
  type JobLine,
  type WorksFinalAccountSave,
  type WorksFinalMoney,
  type WorksOldInvoiceCheck,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { dateText } from '../alerts/text.js';
import { transition } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { revisionChanged, nextRevision } from '../db/revision.js';
import { openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { salesCreditNotes, salesInvoices } from '../db/schema/bills.js';
import { companyStateCode } from '../bills/common.js';
import { users } from '../db/schema/identity.js';
import { bookingCredits, bookingExtraLines, bookingExtras, bookingStages, worksBills, worksFinalAccountCreditNotes, worksFinalAccountExtras, worksFinalAccountLines, worksFinalAccounts, worksOldInvoiceAcks } from '../db/schema/sales.js';
import { conflict, DomainError } from '../errors.js';
import { beforeErpBilled, beforeErpOf, beforeErpRows } from '../sales/beforeErp.js';
import { getBooking, lockBooking } from '../sales/bookings.js';
import type { AuditInfo } from '../sales/common.js';
import { createSalesCreditNote, creditableOn } from '../sales/creditNotes.js';
import { bookingDocument, bookingInvoiceIds } from '../sales/credits.js';
import { raiseExtraDemand } from '../sales/extras.js';
import { assertBillDate, billedByLine, getWorksBill, writeWorksBill } from './bills.js';
import { jobLinesOf, worksBooking } from './jobLines.js';
import { jobProgress } from './measurements.js';

/**
 * Pass 12, 2.4 (research B2; Pass 11 review I-1): the final account by trade of a works booking.
 * Each job line's final quantity (saved, else the verified measured total up to the agreed one) at
 * its rate, plus agreed extras without lines, less agreed credits, with GST at the booking's one
 * rate, against what was billed (posted invoices less posted credit notes) and received. Signing
 * freezes the figures and raises, as drafts, a final bill for work not yet billed or credit notes
 * for work billed above the final measurement. Nothing posts until those drafts are approved.
 */

type Code = keyof typeof ERROR_MESSAGES & string;
const refuse = (code: Code, status: number) => new DomainError(code, status, ERROR_MESSAGES[code] as string);
const lineName = (l: Pick<JobLine, 'lineNo' | 'description'>) => `Line ${l.lineNo} (${l.description})`;
const OPEN = ['draft', 'submitted', 'verified'] as const;

/**
 * Re-review N-2: a job line's value in the final account. Each running bill rounds its own part to the
 * paisa, so the parts of a line billed in two or more bills can sum a paisa away from the whole. Up to
 * the quantity on live bills, the line is worth what those bills carry; the rest, if any, at its rate.
 * So the final bill (or nothing) prices exactly what is left, and rounding never leaves a paisa that
 * no line can bill. A line billed above its final quantity is worth its final quantity at the rate,
 * and the difference goes on credit notes.
 */
export function lineValuePaise(finalMilli: bigint, billedMilli: bigint, billedAmountPaise: number, ratePaise: number): number {
  if (finalMilli < billedMilli) return areaValuePaise(milliToQty(finalMilli), ratePaise);
  return billedAmountPaise + areaValuePaise(milliToQty(finalMilli - billedMilli), ratePaise);
}

/** One line of the final account, as the screen and the print show it and as signing freezes it. */
export interface WorksFinalLine {
  jobLineId: string;
  lineNo: number;
  source: JobLine['source'];
  trade: JobLine['trade'];
  description: string;
  unit: JobLine['unit'];
  ratePaise: number;
  agreedQty: string;
  measuredQty: string;
  finalQty: string;
  note: string | null;
  /** On live works bills (running and final). */
  billedQty: string;
  /** What the line is worth (re-review N-2: what its live bills carry, plus the rest at the rate). */
  amountPaise: number;
}

/** Every figure of the final account by trade. */
export interface WorksFinalFigures extends WorksFinalMoney {
  lines: WorksFinalLine[];
  /** Posted bills and demands less posted credit notes, with GST. */
  billedPaise: number;
  receivedBeforeErpPaise: number;
  beforeErpOpeningNo: string | null;
  tdsPaise: number;
  agreedValuePaise: number;
  gstNote: string;
}

/**
 * The booking's posted invoices less posted credit notes, before GST and with it (each invoice's
 * total as it was rounded), and its stages demanded before the ERP in a posted opening (review C-1).
 */
async function billedOf(db: DbOrTx, bookingId: string) {
  const ids = bookingInvoiceIds(bookingId);
  const [inv] = await db
    .select({ taxable: sql<number>`coalesce(sum(${salesInvoices.taxablePaise}), 0)::bigint`.mapWith(Number), total: sql<number>`coalesce(sum(${salesInvoices.totalPaise}), 0)::bigint`.mapWith(Number) })
    .from(salesInvoices)
    .where(and(eq(salesInvoices.status, 'posted'), sql`${salesInvoices.id} in ${ids}`));
  const [cn] = await db
    .select({ taxable: sql<number>`coalesce(sum(${salesCreditNotes.taxablePaise}), 0)::bigint`.mapWith(Number), total: sql<number>`coalesce(sum(${salesCreditNotes.totalPaise}), 0)::bigint`.mapWith(Number) })
    .from(salesCreditNotes)
    .where(and(eq(salesCreditNotes.status, 'posted'), sql`${salesCreditNotes.invoiceId} in ${ids}`));
  const before = await beforeErpBilled(db, bookingId);
  return { taxablePaise: (inv?.taxable ?? 0) - (cn?.taxable ?? 0) + before.taxablePaise, totalPaise: (inv?.total ?? 0) - (cn?.total ?? 0) + before.totalPaise };
}

/** The booking's invoices and credit notes still in approval (raised, not yet posted or discarded): before GST and with it. */
async function pendingOf(db: DbOrTx, bookingId: string) {
  const ids = bookingInvoiceIds(bookingId);
  const [inv] = await db
    .select({ taxable: sql<number>`coalesce(sum(${salesInvoices.taxablePaise}), 0)::bigint`.mapWith(Number), total: sql<number>`coalesce(sum(${salesInvoices.totalPaise}), 0)::bigint`.mapWith(Number) })
    .from(salesInvoices)
    .where(and(inArray(salesInvoices.status, [...OPEN]), sql`${salesInvoices.id} in ${ids}`));
  const [cn] = await db
    .select({ taxable: sql<number>`coalesce(sum(${salesCreditNotes.taxablePaise}), 0)::bigint`.mapWith(Number), total: sql<number>`coalesce(sum(${salesCreditNotes.totalPaise}), 0)::bigint`.mapWith(Number) })
    .from(salesCreditNotes)
    .where(and(inArray(salesCreditNotes.status, [...OPEN]), sql`${salesCreditNotes.invoiceId} in ${ids}`));
  return { taxablePaise: (inv?.taxable ?? 0) - (cn?.taxable ?? 0), totalPaise: (inv?.total ?? 0) - (cn?.total ?? 0) };
}

/** Review I-2: the booking's agreed extras with no lines (a lump sum) and no live demand, by number. */
async function undemandedLumps(db: DbOrTx, bookingId: string) {
  return db
    .select({ id: bookingExtras.id, extraNo: bookingExtras.extraNo, description: bookingExtras.description, amountPaise: bookingExtras.amountPaise })
    .from(bookingExtras)
    .leftJoin(salesInvoices, eq(salesInvoices.id, bookingExtras.salesInvoiceId))
    .where(
      and(
        eq(bookingExtras.bookingId, bookingId),
        eq(bookingExtras.status, 'agreed'),
        sql`not exists (select 1 from ${bookingExtraLines} where ${bookingExtraLines.extraId} = ${bookingExtras.id})`,
        sql`(${bookingExtras.salesInvoiceId} is null or ${salesInvoices.status} = 'cancelled')`,
      ),
    )
    .orderBy(asc(bookingExtras.extraNo));
}

/**
 * Review I-3: what the invoices (or credit notes) for `toBillPaise` will come to, as signing raises
 * them: each lump-sum extra not yet demanded on an invoice of its own, the rest on the final bill (an
 * invoice, rounded to the rupee) or, below zero, on credit notes (not rounded). Documents already
 * raised and still in approval count at their own totals.
 */
async function toBillTotalOf(db: DbOrTx, bookingId: string, toBillPaise: number, gstBps: number, interState: boolean): Promise<number> {
  const invoiceTotal = (taxablePaise: number) => salesInvoiceAmounts([{ taxablePaise, gstBps }], { interState }).totals.totalPaise;
  const pending = await pendingOf(db, bookingId);
  let rest = toBillPaise - pending.taxablePaise;
  let total = pending.totalPaise;
  for (const e of await undemandedLumps(db, bookingId)) {
    total += invoiceTotal(e.amountPaise);
    rest -= e.amountPaise;
  }
  if (rest > 0) total += invoiceTotal(rest);
  if (rest < 0) total -= -rest + gstOn(-rest, gstBps, interState).gstPaise;
  return total;
}

/** Review I-2: the demands signing raised for lump-sum extras, live ones only (a reopened account's are discarded). */
async function extraDemandsOf(db: DbOrTx, finalAccountId: string) {
  return db
    .select({ extraId: bookingExtras.id, extraNo: bookingExtras.extraNo, description: bookingExtras.description, invoiceId: salesInvoices.id, invoiceNo: salesInvoices.docNo, invoiceStatus: salesInvoices.status, taxablePaise: salesInvoices.taxablePaise, totalPaise: salesInvoices.totalPaise })
    .from(worksFinalAccountExtras)
    .innerJoin(bookingExtras, eq(bookingExtras.id, worksFinalAccountExtras.extraId))
    .innerJoin(salesInvoices, eq(salesInvoices.id, worksFinalAccountExtras.salesInvoiceId))
    .where(and(eq(worksFinalAccountExtras.finalAccountId, finalAccountId), ne(salesInvoices.status, 'cancelled')))
    .orderBy(asc(bookingExtras.extraNo));
}

/** The credit notes a final account raised, live ones only (a reopened account's are discarded). */
async function creditNotesOf(db: DbOrTx, finalAccountId: string) {
  return db
    .select({ id: salesCreditNotes.id, docNo: salesCreditNotes.docNo, status: salesCreditNotes.status, noteDate: salesCreditNotes.noteDate, taxablePaise: salesCreditNotes.taxablePaise, totalPaise: salesCreditNotes.totalPaise, invoiceId: salesCreditNotes.invoiceId, invoiceNo: salesInvoices.docNo })
    .from(worksFinalAccountCreditNotes)
    .innerJoin(salesCreditNotes, eq(salesCreditNotes.id, worksFinalAccountCreditNotes.creditNoteId))
    .innerJoin(salesInvoices, eq(salesInvoices.id, salesCreditNotes.invoiceId))
    .where(and(eq(worksFinalAccountCreditNotes.finalAccountId, finalAccountId), ne(salesCreditNotes.status, 'cancelled')))
    .orderBy(asc(salesCreditNotes.createdAt));
}

/** The final account by trade of a works booking (422 JOB_NOT_WORKS for any other), with its current and signed figures. */
export async function worksFinalAccount(db: DbOrTx, bookingId: string) {
  await worksBooking(db, bookingId);
  const b = await getBooking(db, bookingId);
  const [fa] = await db.select().from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, bookingId));
  const savedLines = fa ? await db.select().from(worksFinalAccountLines).where(eq(worksFinalAccountLines.finalAccountId, fa.id)) : [];
  const saved = new Map(savedLines.map((l) => [l.jobLineId, l]));
  const jobLines = await jobLinesOf(db, bookingId);
  const progress = new Map((await jobProgress(db, bookingId)).map((p) => [p.jobLineId, p]));
  const billed = await billedByLine(db, bookingId);
  const lines: WorksFinalLine[] = jobLines.map((l) => {
    const agreed = qtyToMilli(l.agreedQty);
    const measured = qtyToMilli(progress.get(l.id)?.measuredQty ?? '0');
    const s = saved.get(l.id);
    const finalMilli = s ? qtyToMilli(s.finalQty) : measured < agreed ? measured : agreed;
    const finalQty = milliToQty(finalMilli);
    const onBills = billed.get(l.id);
    const billedMilli = qtyToMilli(onBills?.liveQty ?? '0');
    return {
      jobLineId: l.id,
      lineNo: l.lineNo,
      source: l.source,
      trade: l.trade,
      description: l.description,
      unit: l.unit,
      ratePaise: l.ratePaise,
      agreedQty: milliToQty(agreed),
      measuredQty: milliToQty(measured),
      finalQty,
      note: s?.note ?? null,
      billedQty: milliToQty(billedMilli),
      amountPaise: lineValuePaise(finalMilli, billedMilli, onBills?.liveAmountPaise ?? 0, l.ratePaise),
    };
  });
  // 3.1's extras by quantity come in as job lines (and their reductions lower quoted lines), so only
  // agreed extras with no lines (a lump sum) are counted as extras (4.10: both kinds on one job).
  const [lump] = await db
    .select({ paise: sql<number>`coalesce(sum(${bookingExtras.amountPaise}), 0)::bigint`.mapWith(Number) })
    .from(bookingExtras)
    .where(and(eq(bookingExtras.bookingId, bookingId), eq(bookingExtras.status, 'agreed'), sql`not exists (select 1 from ${bookingExtraLines} where ${bookingExtraLines.extraId} = ${bookingExtras.id})`));
  const billedNow = await billedOf(db, bookingId);
  // As the area final account counts it (Pass 11 review I-2): posted token and payment receipts, TDS included, and money received before the ERP.
  const posted = b.receipts.filter((r) => (r.kind === 'token' || r.kind === 'payment') && r.voucherStatus === 'posted');
  const before = await beforeErpOf(db, bookingId);
  const receivedBeforeErpPaise = before.receivedPaise + before.advancePaise;
  const interState = !!b.project.stateCode && b.project.stateCode !== (await companyStateCode(db));
  const extrasPaise = lump?.paise ?? 0;
  const linesValue = lines.reduce((s, l) => s + l.amountPaise, 0);
  const toBillPaise = linesValue + extrasPaise - b.money.creditsAgreedPaise - billedNow.taxablePaise;
  const money = worksFinalFigures({
    lines,
    extrasPaise,
    creditsPaise: b.money.creditsAgreedPaise,
    gstBps: b.gstBps,
    billedTaxablePaise: billedNow.taxablePaise,
    receivedPaise: posted.reduce((s, r) => s + r.amountPaise, 0) + receivedBeforeErpPaise,
    // Review I-3: what the client owes is what the invoices come to, each rounded to the rupee.
    billedTotalPaise: billedNow.totalPaise,
    toBillTotalPaise: await toBillTotalOf(db, bookingId, toBillPaise, b.gstBps, interState),
  });
  const current: WorksFinalFigures = {
    ...money,
    lines,
    billedPaise: billedNow.totalPaise,
    receivedBeforeErpPaise,
    beforeErpOpeningNo: [...before.stages.values(), ...before.advances].find((r) => r.posted)?.openingNo ?? null,
    tdsPaise: posted.reduce((s, r) => s + r.tdsPaise, 0),
    agreedValuePaise: b.agreementValuePaise,
    gstNote: `GST at ${b.gstBps / 100}% on every line, as on the quotation: CA to confirm. A credit note from the final account and its month: CA to confirm.`,
  };
  const finalBill = fa?.finalBillId ? await getWorksBill(db, fa.finalBillId) : null;
  const creditNotes = fa ? await creditNotesOf(db, fa.id) : [];
  const extraDemands = fa ? await extraDemandsOf(db, fa.id) : [];
  const signed = fa?.status === 'signed';
  // Review I-2: what signing would demand besides the final bill.
  const extrasToDemand = signed ? [] : await undemandedLumps(db, bookingId);
  // Pass 13 T-1: old invoices of the client in the opening that could be for this job, and the owner's check of each.
  const oldInvoices = await oldInvoicesOf(db, b);
  return {
    booking: { id: b.id, bookingNo: b.bookingNo, stage: b.stage, billingMode: b.billing?.mode ?? null, clientName: b.client.name, projectCode: b.project.code, projectName: b.project.name, siteAddress: b.project.siteAddress },
    id: fa?.id ?? null,
    status: (fa?.status ?? 'draft') as 'draft' | 'signed',
    saved: !!fa,
    note: fa?.note ?? null,
    signedOn: fa?.signedOn ?? null,
    signedDocumentId: fa?.signedDocumentId ?? null,
    updatedAt: fa?.updatedAt.toISOString() ?? null,
    lines,
    current,
    snapshot: signed ? (fa!.snapshot as unknown as WorksFinalFigures) : null,
    finalBill,
    creditNotes,
    extraDemands,
    extrasToDemand,
    oldInvoices,
    /**
     * Signed, its final bill, credit notes and extras' demands posted (or none), nothing left to bill,
     * and nothing left to pay or refund. The balance is exact to the paisa: the total is what the
     * posted invoices came to, round-off and all (review I-3).
     */
    settled:
      signed &&
      (!finalBill || finalBill.invoiceStatus === 'posted') &&
      creditNotes.every((n) => n.status === 'posted') &&
      extraDemands.every((d) => d.invoiceStatus === 'posted') &&
      current.toBillPaise === 0 &&
      current.balancePaise === 0,
  };
}
export type WorksFinalAccount = Awaited<ReturnType<typeof worksFinalAccount>>;

/** Locks the booking (a works booking, not cancelled) and its final account. */
async function lockAccount(tx: Tx, bookingId: string) {
  const b = await lockBooking(tx, bookingId);
  await worksBooking(tx, bookingId);
  if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
  const [fa] = await tx.select().from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, bookingId)).for('update');
  return { b, fa: fa ?? null };
}

/** Saves the final quantities (bookings.manage), while the account is a draft. */
export async function saveWorksFinalAccount(tx: Tx, bookingId: string, body: WorksFinalAccountSave, actor: Actor, audit: AuditInfo = {}) {
  const { fa } = await lockAccount(tx, bookingId);
  if (fa?.status === 'signed') throw refuse('WORKS_FINAL_ACCOUNT_SIGNED', 409);
  if (fa && revisionChanged(body.expectedUpdatedAt, fa.updatedAt)) throw conflict('WORKS_FINAL_ACCOUNT_CHANGED');
  const lines = new Map((await jobLinesOf(tx, bookingId)).map((l) => [l.id, l]));
  for (const l of body.lines) {
    const line = lines.get(l.jobLineId.toLowerCase());
    if (!line) throw new DomainError('UNKNOWN_REFERENCE', 422, 'A line is not on this job');
    if (qtyToMilli(l.finalQty) > qtyToMilli(line.agreedQty)) throw new DomainError('FINAL_QTY_ABOVE_AGREED', 422, ERROR_MESSAGES.FINAL_QTY_ABOVE_AGREED(lineName(line)));
  }
  const note = body.note?.trim() || null;
  let id = fa?.id;
  if (fa) await tx.update(worksFinalAccounts).set({ note, updatedAt: nextRevision(worksFinalAccounts.updatedAt) }).where(eq(worksFinalAccounts.id, fa.id));
  else id = (await tx.insert(worksFinalAccounts).values({ bookingId, note, createdBy: actor.id }).returning({ id: worksFinalAccounts.id }))[0]!.id;
  const before = fa ? await tx.select().from(worksFinalAccountLines).where(eq(worksFinalAccountLines.finalAccountId, fa.id)) : [];
  await tx.delete(worksFinalAccountLines).where(eq(worksFinalAccountLines.finalAccountId, id!));
  const values = body.lines.map((l) => ({ finalAccountId: id!, jobLineId: l.jobLineId.toLowerCase(), finalQty: milliToQty(qtyToMilli(l.finalQty)), note: l.note?.trim() || null }));
  if (values.length) await tx.insert(worksFinalAccountLines).values(values);
  await writeAudit(tx, { actor, ...audit, action: fa ? 'update' : 'create', entity: 'works_final_accounts', entityId: id!, before: fa ? { note: fa.note, lines: before } : null, after: { note, lines: values } });
}

/** The bills, demands and credit notes of the booking still in approval, named as the refusal says them. */
async function openDrafts(tx: Tx, bookingId: string): Promise<string[]> {
  const bills = await tx
    .select({ billNo: worksBills.billNo, kind: worksBills.kind })
    .from(worksBills)
    .innerJoin(salesInvoices, eq(salesInvoices.id, worksBills.salesInvoiceId))
    .where(and(eq(worksBills.bookingId, bookingId), inArray(salesInvoices.status, [...OPEN])))
    .orderBy(asc(worksBills.billNo));
  const stages = await tx
    .select({ name: bookingStages.name })
    .from(bookingStages)
    .innerJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
    .where(and(eq(bookingStages.bookingId, bookingId), inArray(salesInvoices.status, [...OPEN])))
    .orderBy(asc(bookingStages.lineNo));
  const extras = await tx
    .select({ extraNo: bookingExtras.extraNo })
    .from(bookingExtras)
    .innerJoin(salesInvoices, eq(salesInvoices.id, bookingExtras.salesInvoiceId))
    .where(and(eq(bookingExtras.bookingId, bookingId), inArray(salesInvoices.status, [...OPEN])))
    .orderBy(asc(bookingExtras.extraNo));
  const [notes] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(salesCreditNotes)
    .where(and(inArray(salesCreditNotes.status, [...OPEN]), sql`${salesCreditNotes.invoiceId} in ${bookingInvoiceIds(bookingId)}`));
  return [
    ...bills.map((x) => (x.kind === 'final' ? 'the final bill' : `Running bill ${x.billNo}`)),
    ...stages.map((s) => `the ${s.name} demand`),
    ...extras.map((e) => `the demand for extra ${e.extraNo}`),
    ...((notes?.n ?? 0) > 0 ? [(notes!.n === 1 ? 'a credit note' : `${notes!.n} credit notes`) + ' on this booking'] : []),
  ];
}
/** Pass 13 T-1: an old invoice of the client in the opening, and the owner's check of it for this booking. */
export interface OldInvoice {
  openingRowId: string;
  docNo: string | null;
  docDate: string | null;
  amountPaise: number;
  /** The opening is approved (posted), so the row can no longer be corrected there. */
  openingPosted: boolean;
  checked: { reason: string; byName: string; at: string } | null;
}

/**
 * Re-review deploy note 2, narrowed by Pass 13 T-1: the old invoices of the booking's client entered
 * in an opening that is not cancelled as dues (`party_dues`, kind `invoice`) that could be for this
 * job: on the job's own site, in an opening that starts on or after the booking date (a job booked
 * after the start day cannot have been billed before the ERP). Such a row keeps only what was still
 * due on the start day: not what the invoice billed before GST, nor which work it was for. So the
 * final account cannot count it as billed, and signing waits until the opening is corrected (while it
 * is not approved) or the owner has checked the row for this booking (precheck.sql section 18).
 */
export async function oldInvoicesOf(db: DbOrTx, b: { id: string; clientPartyId: string; projectId: string; bookingDate: string }): Promise<OldInvoice[]> {
  const rows = await db
    .select({
      openingRowId: openingBalanceRows.id,
      docNo: openingBalanceRows.docNo,
      docDate: openingBalanceRows.docDate,
      amountPaise: openingBalanceRows.debitPaise,
      openingStatus: openingBalances.status,
      reason: worksOldInvoiceAcks.reason,
      byName: users.name,
      at: worksOldInvoiceAcks.acknowledgedAt,
    })
    .from(openingBalanceRows)
    .innerJoin(openingBalances, eq(openingBalances.id, openingBalanceRows.openingId))
    .leftJoin(worksOldInvoiceAcks, and(eq(worksOldInvoiceAcks.openingRowId, openingBalanceRows.id), eq(worksOldInvoiceAcks.bookingId, b.id)))
    .leftJoin(users, eq(users.id, worksOldInvoiceAcks.acknowledgedBy))
    .where(
      and(
        ne(openingBalances.status, 'cancelled'),
        eq(openingBalanceRows.section, 'party_dues'),
        sql`${openingBalanceRows.ref}->>'kind' = 'invoice'`,
        eq(openingBalanceRows.partyId, b.clientPartyId),
        eq(openingBalanceRows.projectId, b.projectId),
        gte(openingBalances.asOf, b.bookingDate),
      ),
    )
    .orderBy(asc(openingBalanceRows.lineNo));
  return rows.map((r) => ({
    openingRowId: r.openingRowId,
    docNo: r.docNo,
    docDate: r.docDate,
    amountPaise: r.amountPaise,
    openingPosted: r.openingStatus === 'posted',
    checked: r.reason != null && r.at ? { reason: r.reason, byName: r.byName ?? '', at: r.at.toISOString() } : null,
  }));
}

const docName = (r: Pick<OldInvoice, 'docNo'>) => r.docNo ?? 'with no number';

/**
 * Pass 13 T-1: the owner checks the named old invoices of the client in the approved opening for this
 * booking, once each, and says why signing does not bill their work again; then signing goes ahead.
 * The booking, then its final account, are locked first, as signing takes them, so a check and a
 * signature run one after the other. The same request id again returns the first check (`replayed`);
 * the same id with other details is 409 WORKS_OLD_INVOICE_REQUEST_CHANGED.
 */
export async function checkOldInvoices(tx: Tx, bookingId: string, body: WorksOldInvoiceCheck, actor: Actor, audit: AuditInfo = {}): Promise<{ replayed: boolean }> {
  const requestId = body.requestId.toLowerCase();
  const named = body.openingRowIds.map((id) => id.toLowerCase());
  const reason = body.reason.trim();
  const { b, fa } = await lockAccount(tx, bookingId);
  const prior = await tx.select().from(worksOldInvoiceAcks).where(and(eq(worksOldInvoiceAcks.bookingId, bookingId), eq(worksOldInvoiceAcks.requestId, requestId)));
  if (prior.length) {
    const same =
      prior.length === named.length &&
      prior.every((p) => p.acknowledgedBy === actor.id && p.reason === reason && named.includes(p.openingRowId));
    if (!same) throw conflict('WORKS_OLD_INVOICE_REQUEST_CHANGED');
    return { replayed: true };
  }
  if (fa?.status === 'signed') throw refuse('WORKS_FINAL_ACCOUNT_SIGNED', 409);
  const byId = new Map((await oldInvoicesOf(tx, b)).map((r) => [r.openingRowId, r]));
  const picked = named.map((id) => byId.get(id));
  if (picked.some((r) => !r)) throw refuse('WORKS_OLD_INVOICE_UNKNOWN', 422);
  const rows = picked as OldInvoice[];
  if (rows.some((r) => !r.openingPosted)) throw refuse('WORKS_OLD_INVOICE_OPENING_OPEN', 409);
  const done = rows.filter((r) => r.checked);
  if (done.length) throw new DomainError('WORKS_OLD_INVOICE_CHECKED', 409, ERROR_MESSAGES.WORKS_OLD_INVOICE_CHECKED(listText(done.map(docName))));
  await tx.insert(worksOldInvoiceAcks).values(rows.map((r) => ({ bookingId, openingRowId: r.openingRowId, docNo: r.docNo, reason, requestId, acknowledgedBy: actor.id })));
  await writeAudit(tx, {
    actor,
    ...audit,
    action: 'old_invoices_checked',
    entity: 'bookings',
    entityId: bookingId,
    after: { reason, requestId, invoices: rows.map((r) => ({ openingRowId: r.openingRowId, docNo: r.docNo, docDate: r.docDate, amountPaise: r.amountPaise })) },
  });
  return { replayed: false };
}

const listText = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** The largest taxable value whose total at `gstBps` fits in `left`. */
function taxableWithin(left: number, gstBps: number, interState: boolean): number {
  if (left <= 0) return 0;
  let t = Math.floor((left * 10_000) / (10_000 + gstBps));
  while (t > 0 && t + gstOn(t, gstBps, interState).gstPaise > left) t--;
  while (t + 1 + gstOn(t + 1, gstBps, interState).gstPaise <= left) t++;
  return t;
}

/**
 * Signs the final account (bookings.approve) with the paper both sides signed, filed on the client
 * or the project. The figures are frozen, then: work not yet billed raises a final bill draft (dated
 * `signedOn`, checked against the opening and locked months); work billed above the final
 * measurement raises draft credit notes, against the booking's posted invoices from the newest back.
 */
export async function signWorksFinalAccount(tx: Tx, bookingId: string, input: { signedDocumentId?: string | null; signedOn: string }, actor: Actor, audit: AuditInfo = {}) {
  const { b, fa: locked } = await lockAccount(tx, bookingId);
  if (locked?.status === 'signed') throw refuse('WORKS_FINAL_ACCOUNT_SIGNED', 409);
  if (!(await bookingDocument(tx, input.signedDocumentId, b))) throw refuse('FINAL_ACCOUNT_NEEDS_SCAN', 422);
  await assertBillDate(tx, input.signedOn, b.bookingDate);
  const drafts = await openDrafts(tx, bookingId);
  if (drafts.length) throw new DomainError('WORKS_FINAL_ACCOUNT_DRAFTS_OPEN', 409, ERROR_MESSAGES.WORKS_FINAL_ACCOUNT_DRAFTS_OPEN(listText(drafts)));
  // Re-review N-3: the account counts only a posted opening's rows; one still in approval would be missed.
  // The opening's save locks this booking first (`lockForSave`), so it cannot add one meanwhile.
  if ((await beforeErpRows(tx, { bookingIds: [bookingId] })).some((r) => !r.posted)) throw refuse('WORKS_FINAL_ACCOUNT_OPENING_OPEN', 409);
  // Re-review deploy note 2, narrowed by Pass 13 T-1: an old invoice of the client in the opening's
  // dues that could be for this job. Corrected in the opening while it is not approved; checked by the
  // owner once it is (an approved opening cannot change).
  const old = (await oldInvoicesOf(tx, b)).filter((r) => !r.checked);
  const open = old.filter((r) => !r.openingPosted);
  if (open.length) throw new DomainError('WORKS_FINAL_ACCOUNT_OLD_INVOICE', 409, ERROR_MESSAGES.WORKS_FINAL_ACCOUNT_OLD_INVOICE(listText(open.map(docName))));
  if (old.length) throw new DomainError('WORKS_FINAL_ACCOUNT_OLD_INVOICE', 409, ERROR_MESSAGES.WORKS_OLD_INVOICE_NOT_CHECKED(listText(old.map(docName))));
  const faId = locked?.id ?? (await tx.insert(worksFinalAccounts).values({ bookingId, createdBy: actor.id }).returning({ id: worksFinalAccounts.id }))[0]!.id;
  const acc = await worksFinalAccount(tx, bookingId);
  const f = acc.current;
  let finalBillId: string | null = null;
  const creditNoteIds: string[] = [];
  // Review I-2: an agreed lump-sum extra not yet demanded is demanded now, on an invoice of its own;
  // the final bill carries the rest, so every agreed rupee is invoiced once.
  const lumps = await undemandedLumps(tx, bookingId);
  const jobToBill = f.toBillPaise - lumps.reduce((s, e) => s + e.amountPaise, 0);
  if (jobToBill > 0) {
    const byId = new Map((await jobLinesOf(tx, bookingId)).map((l) => [l.id, l]));
    // Re-review N-2: each line at its value less what its live bills carry, to the paisa, so the
    // gross is exactly the lines' unbilled value and `recovered` exactly the advance and stage demands.
    const onBills = await billedByLine(tx, bookingId);
    const more = f.lines
      .map((l) => ({ l, qty: qtyToMilli(l.finalQty) - qtyToMilli(l.billedQty), amountPaise: l.amountPaise - (onBills.get(l.jobLineId)?.liveAmountPaise ?? 0) }))
      .filter((x) => x.qty > 0n && x.amountPaise > 0);
    const gross = more.reduce((s, x) => s + x.amountPaise, 0);
    // What was billed beyond the lines' own bills (an advance, or stage demands, before the ERP or in
    // it, or an extra's own demand) comes off the final bill.
    const recovered = gross - jobToBill;
    if (recovered < 0) throw new DomainError('WORKS_FINAL_BILL_SHORT', 409, ERROR_MESSAGES.WORKS_FINAL_BILL_SHORT(formatINR(-recovered)));
    const split = splitByAmount(more.map((x) => x.amountPaise), recovered);
    const bill = await writeWorksBill(
      tx,
      b,
      {
        kind: 'final',
        billDate: input.signedOn,
        unsignedReason: null,
        lines: more.map((x, i) => ({ line: byId.get(x.l.jobLineId)!, qty: milliToQty(x.qty), amountPaise: x.amountPaise, recoveredPaise: split[i]!, basis: `final account signed ${dateText(input.signedOn)}` })),
      },
      actor,
      audit,
    );
    finalBillId = bill.id;
  } else if (jobToBill < 0) {
    let rest = -jobToBill;
    const invoices = await tx
      .select({ id: salesInvoices.id, interState: salesInvoices.interState })
      .from(salesInvoices)
      .where(and(eq(salesInvoices.status, 'posted'), lte(salesInvoices.invoiceDate, input.signedOn), sql`${salesInvoices.id} in ${bookingInvoiceIds(bookingId)}`))
      .orderBy(desc(salesInvoices.invoiceDate), desc(salesInvoices.docNo));
    for (const inv of invoices) {
      if (rest <= 0) break;
      const take = Math.min(rest, taxableWithin(await creditableOn(tx, inv.id), b.gstBps, inv.interState));
      if (take <= 0) continue;
      const id = await createSalesCreditNote(
        tx,
        {
          invoiceId: inv.id,
          noteDate: input.signedOn,
          reason: `Final account of ${b.bookingNo}: work billed above the final measurement`,
          description: `Final account by trade of ${b.bookingNo}: work billed above the final measurement`,
          taxablePaise: take,
          gstBps: b.gstBps,
        },
        actor,
        audit,
      );
      await tx.insert(worksFinalAccountCreditNotes).values({ finalAccountId: faId, creditNoteId: id });
      creditNoteIds.push(id);
      rest -= take;
    }
    if (rest > 0) throw new DomainError('CREDIT_NOTE_MORE_THAN_INVOICE', 422, ERROR_MESSAGES.CREDIT_NOTE_MORE_THAN_INVOICE(formatINR(-jobToBill - rest)));
  }
  const extraInvoiceIds: string[] = [];
  for (const e of lumps) {
    const invoice = await raiseExtraDemand(tx, b, e, { invoiceDate: input.signedOn, dueDate: null, note: `raised on signing the final account by trade` }, actor, audit);
    await tx.insert(worksFinalAccountExtras).values({ finalAccountId: faId, extraId: e.id, salesInvoiceId: invoice.id });
    extraInvoiceIds.push(invoice.id);
  }
  // Pass 13 T-2: the agreed credits this signature counts (f.creditsPaise). One agreed later is not among them.
  const signedCreditIds = (await tx.select({ id: bookingCredits.id }).from(bookingCredits).where(and(eq(bookingCredits.bookingId, bookingId), eq(bookingCredits.status, 'agreed'))).orderBy(asc(bookingCredits.creditNo))).map((c) => c.id);
  await tx
    .update(worksFinalAccounts)
    .set({ status: 'signed', signedDocumentId: input.signedDocumentId!, signedOn: input.signedOn, snapshot: f as unknown as Record<string, unknown>, finalBillId, signedCreditIds, updatedAt: nextRevision(worksFinalAccounts.updatedAt) })
    .where(eq(worksFinalAccounts.id, faId));
  await writeAudit(tx, { actor, ...audit, action: 'sign', entity: 'works_final_accounts', entityId: faId, before: { status: 'draft' }, after: { status: 'signed', signedOn: input.signedOn, documentId: input.signedDocumentId, finalBillId, creditNoteIds, extraInvoiceIds, signedCreditIds, snapshot: f } });
}

/**
 * Reopens a signed final account (the owner) while its final bill's invoice, every credit note and
 * every extra's demand it raised are drafts or cancelled; the drafts are discarded through their own
 * workflows.
 */
export async function reopenWorksFinalAccount(tx: Tx, bookingId: string, reason: string, actor: Actor, audit: AuditInfo = {}) {
  const { fa } = await lockAccount(tx, bookingId);
  if (!fa || fa.status !== 'signed') throw refuse('FINAL_ACCOUNT_NOT_SIGNED', 409);
  const bill = fa.finalBillId ? await getWorksBill(tx, fa.finalBillId) : null;
  const notes = await creditNotesOf(tx, fa.id);
  const demands = await extraDemandsOf(tx, fa.id);
  if ((bill && bill.invoiceStatus !== 'draft' && bill.invoiceStatus !== 'cancelled') || notes.some((n) => n.status !== 'draft') || demands.some((d) => d.invoiceStatus !== 'draft')) {
    throw refuse('WORKS_FINAL_ACCOUNT_IN_USE', 409);
  }
  const why = `Final account reopened: ${reason}`;
  if (bill && bill.invoiceStatus === 'draft') await transition(tx, 'sales_invoice', bill.salesInvoiceId, 'discard', actor, why, { audit });
  for (const n of notes) await transition(tx, 'sales_credit_note', n.id, 'discard', actor, why, { audit });
  // Review I-2: the extras' demands signing raised go with it; each extra can be demanded again.
  for (const d of demands) await transition(tx, 'sales_invoice', d.invoiceId, 'discard', actor, why, { audit });
  await tx
    .update(worksFinalAccounts)
    .set({ status: 'draft', signedDocumentId: null, signedOn: null, snapshot: null, finalBillId: null, signedCreditIds: null, updatedAt: nextRevision(worksFinalAccounts.updatedAt) })
    .where(eq(worksFinalAccounts.id, fa.id));
  await writeAudit(tx, { actor, ...audit, action: 'reopen', entity: 'works_final_accounts', entityId: fa.id, before: { status: 'signed', signedOn: fa.signedOn, documentId: fa.signedDocumentId, snapshot: fa.snapshot, finalBillId: fa.finalBillId, signedCreditIds: fa.signedCreditIds }, after: { status: 'draft', reason } });
}
