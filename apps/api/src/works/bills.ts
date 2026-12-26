import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import {
  ADVANCE_TRIGGERS,
  DEFAULT_SAC,
  ERROR_MESSAGES,
  formatINR,
  milliToQty,
  qtyToMilli,
  salesInvoiceAmounts,
  splitByAmount,
  TRADE_LABEL,
  TRADE_UNIT_LABEL,
  worksBillAmounts,
  type JobLine,
  type RunningBillCreate,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { assertPeriodOpen } from '../accounting/periods.js';
import { todayIst } from '../approvals/workflow.js';
import { dateText } from '../alerts/text.js';
import { writeAudit } from '../audit/audit.js';
import { companyStateCode } from '../bills/common.js';
import { createSalesInvoice } from '../bills/sales.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, bookingStages, jobLines, jobMeasurementRows, jobMeasurements, worksBillLines, worksBills, worksFinalAccounts } from '../db/schema/sales.js';
import { conflict, DomainError } from '../errors.js';
import { beforeErpBilled } from '../sales/beforeErp.js';
import { lockBooking } from '../sales/bookings.js';
import type { AuditInfo } from '../sales/common.js';
import { jobLinesOf, worksBooking } from './jobLines.js';
import { jobProgress, registerJobMeasurementGuard } from './measurements.js';
import { registerBillingModeLock } from './stages.js';

/**
 * Pass 12, 2.2 (research B1): the running bill. A works booking billed by measurement bills what the
 * client's measurement book has verified, at the job lines' quoted rates: each line up to its agreed
 * quantity, never a quantity a live bill already took. A start-of-work advance already invoiced is
 * recovered from each bill in the same proportion as it bears to the contract value. The bill is a
 * draft sales invoice made with `createSalesInvoice`; the invoice's own workflow numbers, approves
 * and posts it through `postEntry`. A bill is live while its invoice is not cancelled.
 */

type Code = keyof typeof ERROR_MESSAGES & string;
const refuse = (code: Code, status: number) => new DomainError(code, status, ERROR_MESSAGES[code] as string);
const numberText = (qty: string) => Number(qty).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const lineName = (l: Pick<JobLine, 'lineNo' | 'description'>) => `Line ${l.lineNo} (${l.description})`;

/** Live bills: their invoice is not cancelled. */
const live = sql`${salesInvoices.status} <> 'cancelled'`;

/** Per job line, the quantity and amount on the booking's live bills, and on its posted ones. */
export async function billedByLine(db: DbOrTx, bookingId: string) {
  const rows = await db
    .select({
      jobLineId: worksBillLines.jobLineId,
      liveQty: sql<string>`coalesce(sum(${worksBillLines.qty}), 0)::numeric(14,3)::text`,
      liveAmountPaise: sql<number>`coalesce(sum(${worksBillLines.amountPaise}), 0)::bigint`.mapWith(Number),
      postedQty: sql<string>`coalesce(sum(${worksBillLines.qty}) filter (where ${salesInvoices.status} = 'posted'), 0)::numeric(14,3)::text`,
      postedAmountPaise: sql<number>`coalesce(sum(${worksBillLines.amountPaise}) filter (where ${salesInvoices.status} = 'posted'), 0)::bigint`.mapWith(Number),
    })
    .from(worksBillLines)
    .innerJoin(worksBills, eq(worksBills.id, worksBillLines.worksBillId))
    .innerJoin(salesInvoices, eq(salesInvoices.id, worksBills.salesInvoiceId))
    .where(and(eq(worksBills.bookingId, bookingId), live))
    .groupBy(worksBillLines.jobLineId);
  return new Map(rows.map((r) => [r.jobLineId, r]));
}

/**
 * The taxable value of the booking's posted advance-stage invoices (stages done on booking or at the
 * start of work), and of advance stages demanded before the ERP in a posted opening (review C-1).
 */
export async function advanceBilledPaise(db: DbOrTx, bookingId: string): Promise<number> {
  const [r] = await db
    .select({ paise: sql<number>`coalesce(sum(${salesInvoices.taxablePaise}), 0)::bigint`.mapWith(Number) })
    .from(bookingStages)
    .innerJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
    .where(and(eq(bookingStages.bookingId, bookingId), eq(salesInvoices.status, 'posted'), inArray(bookingStages.worksTrigger, [...ADVANCE_TRIGGERS])));
  return (r?.paise ?? 0) + (await beforeErpBilled(db, bookingId)).advanceTaxablePaise;
}

/** What the booking's live works bills have recovered of the advance. */
export async function advanceRecoveredPaise(db: DbOrTx, bookingId: string): Promise<number> {
  const [r] = await db
    .select({ paise: sql<number>`coalesce(sum(${worksBills.advanceRecoveredPaise}), 0)::bigint`.mapWith(Number) })
    .from(worksBills)
    .innerJoin(salesInvoices, eq(salesInvoices.id, worksBills.salesInvoiceId))
    .where(and(eq(worksBills.bookingId, bookingId), live));
  return r?.paise ?? 0;
}

/**
 * For 2.4, 2.5, 4.7 and 4.9: per job line, the quantity and amount billed on live bills and on
 * posted bills; per booking, the advance billed and what live bills recovered of it.
 */
export async function jobBilling(db: DbOrTx, bookingId: string) {
  const billed = await billedByLine(db, bookingId);
  const lines = (await jobLinesOf(db, bookingId)).map((l) => {
    const b = billed.get(l.id);
    return { jobLineId: l.id, liveQty: b?.liveQty ?? '0.000', liveAmountPaise: b?.liveAmountPaise ?? 0, postedQty: b?.postedQty ?? '0.000', postedAmountPaise: b?.postedAmountPaise ?? 0 };
  });
  return { lines, advanceBilledPaise: await advanceBilledPaise(db, bookingId), advanceRecoveredPaise: await advanceRecoveredPaise(db, bookingId) };
}

/** The verified sheets of the booking up to `asOf`, oldest first, with what each measured per line. */
export async function verifiedSheets(db: DbOrTx, bookingId: string, asOf: string) {
  const rows = await db
    .select({ id: jobMeasurements.id, docNo: jobMeasurements.docNo, measuredOn: jobMeasurements.measuredOn, signed: sql<boolean>`${jobMeasurements.signedDocumentId} is not null`, jobLineId: jobMeasurementRows.jobLineId, qty: jobMeasurementRows.qty })
    .from(jobMeasurementRows)
    .innerJoin(jobMeasurements, eq(jobMeasurements.id, jobMeasurementRows.measurementId))
    .where(and(eq(jobMeasurements.bookingId, bookingId), eq(jobMeasurements.status, 'posted'), lte(jobMeasurements.measuredOn, asOf)))
    .orderBy(asc(jobMeasurements.measuredOn), asc(jobMeasurements.verifiedAt), asc(jobMeasurementRows.rowNo));
  const sheets = new Map<string, { id: string; docNo: string | null; measuredOn: string; signed: boolean; qty: Map<string, bigint> }>();
  for (const r of rows) {
    const s = sheets.get(r.id) ?? { id: r.id, docNo: r.docNo, measuredOn: r.measuredOn, signed: r.signed, qty: new Map<string, bigint>() };
    s.qty.set(r.jobLineId, (s.qty.get(r.jobLineId) ?? 0n) + qtyToMilli(r.qty));
    sheets.set(r.id, s);
  }
  return [...sheets.values()];
}

/**
 * The sheets a bill takes its quantities from, first in first out: per line, earlier bills took the
 * oldest measured quantity, so this bill takes the sheets whose quantity lies after what was billed.
 */
function sheetsBilled(sheets: Awaited<ReturnType<typeof verifiedSheets>>, from: Map<string, bigint>, take: Map<string, bigint>) {
  const cum = new Map<string, bigint>();
  const out: Array<{ id: string; docNo: string | null; measuredOn: string; signed: boolean }> = [];
  for (const s of sheets) {
    let used = false;
    for (const [lineId, q] of s.qty) {
      const before = cum.get(lineId) ?? 0n;
      const after = before + q;
      cum.set(lineId, after);
      const start = from.get(lineId) ?? 0n;
      const end = start + (take.get(lineId) ?? 0n);
      if (q > 0n && end > start && after > start && before < end) used = true;
    }
    if (used) out.push({ id: s.id, docNo: s.docNo, measuredOn: s.measuredOn, signed: s.signed });
  }
  return out;
}

const mismatchText = (l: Pick<JobLine, 'lineNo' | 'gstBps'>, gstBps: number) => `Line ${l.lineNo}: the list says ${(l.gstBps ?? 0) / 100}%, this bill charges ${gstBps / 100}%. CA to confirm.`;

/**
 * What a running bill dated `billDate` would take: per job line the agreed quantity, the verified
 * measured quantity to that day, what live bills took, what is available (the measured quantity up
 * to the agreed one, less billed, never below zero) and what is over the agreed quantity; this bill's
 * quantity (`requested`, else everything available), amount and advance recovered; the sheets it
 * bills with, signed or not; and the totals with GST at the booking's rate. It writes nothing.
 */
export async function planRunningBill(db: DbOrTx, bookingId: string, billDate: string, requested?: RunningBillCreate['lines']) {
  const [b] = await db
    .select({ id: bookings.id, bookingNo: bookings.bookingNo, gstBps: bookings.gstBps, agreementValuePaise: bookings.agreementValuePaise, billingMode: bookings.billingMode, projectId: bookings.projectId, clientName: parties.name, stateCode: projects.stateCode })
    .from(bookings)
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .innerJoin(projects, eq(projects.id, bookings.projectId))
    .where(eq(bookings.id, bookingId));
  const lines = await jobLinesOf(db, bookingId);
  const progress = new Map((await jobProgress(db, bookingId, billDate)).map((p) => [p.jobLineId, p]));
  const billed = await billedByLine(db, bookingId);
  const ask = requested ? new Map(requested.map((r) => [r.jobLineId.toLowerCase(), qtyToMilli(r.qty)])) : null;
  if (ask) for (const id of ask.keys()) if (!lines.some((l) => l.id === id)) throw new DomainError('UNKNOWN_REFERENCE', 422, 'A bill line is not on this job');
  const rows = lines.map((l) => {
    const p = progress.get(l.id)!;
    const agreed = qtyToMilli(l.agreedQty);
    const measured = qtyToMilli(p.measuredQty);
    const was = qtyToMilli(billed.get(l.id)?.liveQty ?? '0');
    const avail = (measured < agreed ? measured : agreed) - was;
    const available = avail > 0n ? avail : 0n;
    const take = ask ? (ask.get(l.id) ?? 0n) : available;
    return { line: l, agreed, measured, was, available, take, overQty: p.overQty, lastMeasuredOn: p.lastMeasuredOn };
  });
  for (const r of rows) {
    if (r.take > r.available) {
      throw new DomainError('WORKS_BILL_MORE_THAN_MEASURED', 422, ERROR_MESSAGES.WORKS_BILL_MORE_THAN_MEASURED(lineName(r.line), `${numberText(milliToQty(r.available))} ${TRADE_UNIT_LABEL[r.line.unit]}`));
    }
  }
  const taking = rows.filter((r) => r.take > 0n);
  const advanceBilled = await advanceBilledPaise(db, bookingId);
  const advanceRecovered = await advanceRecoveredPaise(db, bookingId);
  const amounts = worksBillAmounts({
    lines: taking.map((r) => ({ qty: milliToQty(r.take), ratePaise: r.line.ratePaise })),
    advanceBilledPaise: advanceBilled,
    advanceRecoveredPaise: advanceRecovered,
    agreementValuePaise: b!.agreementValuePaise,
  });
  const byLine = new Map(taking.map((r, i) => [r.line.id, amounts.lines[i]!]));
  const interState = b!.stateCode !== (await companyStateCode(db));
  const tax = salesInvoiceAmounts(amounts.lines.filter((l) => l.taxablePaise > 0).map((l) => ({ taxablePaise: l.taxablePaise, gstBps: b!.gstBps })), { interState });
  const sheets = sheetsBilled(await verifiedSheets(db, bookingId, billDate), new Map(rows.map((r) => [r.line.id, r.was])), new Map(taking.map((r) => [r.line.id, r.take])));
  const [last] = await db.select({ n: sql<number>`coalesce(max(${worksBills.billNo}), 0)::int` }).from(worksBills).where(eq(worksBills.bookingId, bookingId));
  return {
    bookingId: b!.id,
    bookingNo: b!.bookingNo,
    clientName: b!.clientName,
    billingMode: b!.billingMode,
    billDate,
    billNo: (last?.n ?? 0) + 1,
    gstBps: b!.gstBps,
    lines: rows.map((r) => {
      const a = byLine.get(r.line.id);
      return {
        jobLineId: r.line.id,
        lineNo: r.line.lineNo,
        trade: r.line.trade,
        description: r.line.description,
        unit: r.line.unit,
        sac: r.line.sac ?? DEFAULT_SAC,
        listGstBps: r.line.gstBps,
        ratePaise: r.line.ratePaise,
        agreedQty: milliToQty(r.agreed),
        measuredQty: milliToQty(r.measured),
        billedQty: milliToQty(r.was),
        availableQty: milliToQty(r.available),
        overQty: r.overQty,
        thisQty: milliToQty(r.take),
        lastMeasuredOn: r.lastMeasuredOn,
        amountPaise: a?.amountPaise ?? 0,
        recoveredPaise: a?.recoveredPaise ?? 0,
        taxablePaise: a?.taxablePaise ?? 0,
      };
    }),
    advance: { billedPaise: advanceBilled, recoveredBeforePaise: advanceRecovered, thisBillPaise: amounts.recoveredPaise },
    grossPaise: amounts.grossPaise,
    recoveredPaise: amounts.recoveredPaise,
    taxablePaise: amounts.taxablePaise,
    gstPaise: tax.totals.cgstPaise + tax.totals.sgstPaise + tax.totals.igstPaise,
    totalPaise: tax.totals.totalPaise,
    sheets,
    /** 2.3: a line whose list rate of GST differs from the booking's. */
    warnings: lines.filter((l) => l.gstBps != null && l.gstBps !== b!.gstBps).map((l) => mismatchText(l, b!.gstBps)),
    gstNote: `GST at ${b!.gstBps / 100}% on every line, as on the quotation: CA to confirm.`,
  };
}
export type RunningBillPlan = Awaited<ReturnType<typeof planRunningBill>>;

/** A works bill with its invoice and lines, as the booking page and the bill screen show it. */
export async function getWorksBill(db: DbOrTx, id: string) {
  const [h] = await db
    .select({
      id: worksBills.id,
      bookingId: worksBills.bookingId,
      billNo: worksBills.billNo,
      kind: worksBills.kind,
      billDate: worksBills.billDate,
      grossPaise: worksBills.grossPaise,
      advanceRecoveredPaise: worksBills.advanceRecoveredPaise,
      taxablePaise: worksBills.taxablePaise,
      unsignedReason: worksBills.unsignedReason,
      salesInvoiceId: worksBills.salesInvoiceId,
      invoiceNo: salesInvoices.docNo,
      invoiceStatus: salesInvoices.status,
      invoiceTotalPaise: salesInvoices.totalPaise,
      createdBy: worksBills.createdBy,
      createdAt: worksBills.createdAt,
    })
    .from(worksBills)
    .innerJoin(salesInvoices, eq(salesInvoices.id, worksBills.salesInvoiceId))
    .where(eq(worksBills.id, id));
  if (!h) throw new DomainError('NOT_FOUND', 404, 'Bill not found');
  const lines = await db
    .select({ jobLineId: worksBillLines.jobLineId, lineNo: jobLines.lineNo, trade: jobLines.trade, description: jobLines.description, unit: jobLines.unit, qty: sql<string>`${worksBillLines.qty}::text`, ratePaise: worksBillLines.ratePaise, amountPaise: worksBillLines.amountPaise, recoveredPaise: worksBillLines.recoveredPaise, invoiceLineNo: worksBillLines.invoiceLineNo })
    .from(worksBillLines)
    .innerJoin(jobLines, eq(jobLines.id, worksBillLines.jobLineId))
    .where(eq(worksBillLines.worksBillId, id))
    .orderBy(asc(jobLines.lineNo));
  return { ...h, lines };
}
export type WorksBillDetail = Awaited<ReturnType<typeof getWorksBill>>;

/** The booking's works bills, newest first, with their invoices. */
export async function worksBillsOf(db: DbOrTx, bookingId: string) {
  return db
    .select({
      id: worksBills.id,
      billNo: worksBills.billNo,
      kind: worksBills.kind,
      billDate: worksBills.billDate,
      grossPaise: worksBills.grossPaise,
      advanceRecoveredPaise: worksBills.advanceRecoveredPaise,
      taxablePaise: worksBills.taxablePaise,
      unsignedReason: worksBills.unsignedReason,
      salesInvoiceId: worksBills.salesInvoiceId,
      invoiceNo: salesInvoices.docNo,
      invoiceStatus: salesInvoices.status,
      invoiceTotalPaise: salesInvoices.totalPaise,
    })
    .from(worksBills)
    .innerJoin(salesInvoices, eq(salesInvoices.id, worksBills.salesInvoiceId))
    .where(eq(worksBills.bookingId, bookingId))
    .orderBy(desc(worksBills.billNo));
}

/** A bill's date: not after today, not before the booking, and open for posting (422 BEFORE_OPENING, PERIOD_LOCKED). */
export async function assertBillDate(tx: Tx, billDate: string, bookingDate: string): Promise<void> {
  if (billDate > todayIst()) throw new DomainError('BAD_DATE', 422, 'A bill cannot be dated after today.');
  await assertPeriodOpen(tx, billDate);
  if (billDate < bookingDate) throw new DomainError('BAD_DATE', 422, 'A bill cannot be dated before the booking.');
}

export interface WorksBillLineInput {
  line: JobLine;
  qty: string;
  amountPaise: number;
  recoveredPaise: number;
  /** The words in brackets after the rate: "measured to 20 Dec 2026", or "final account signed 26 Dec 2026". */
  basis: string;
}

/**
 * Writes a works bill (running or final) and its draft sales invoice: one invoice line per job line
 * with a taxable value above zero, at the booking's GST rate and the job line's SAC (2.3), place of
 * supply the project's state.
 */
export async function writeWorksBill(
  tx: Tx,
  b: { id: string; bookingNo: string; clientPartyId: string; projectId: string; gstBps: number },
  input: { kind: 'running' | 'final'; billDate: string; lines: WorksBillLineInput[]; unsignedReason: string | null; requestId?: string | null; fingerprint?: string | null },
  actor: Actor,
  audit: AuditInfo = {},
) {
  const [last] = await tx.select({ n: sql<number>`coalesce(max(${worksBills.billNo}), 0)::int` }).from(worksBills).where(eq(worksBills.bookingId, b.id));
  const billNo = (last?.n ?? 0) + 1;
  const [project] = await tx.select({ stateCode: projects.stateCode }).from(projects).where(eq(projects.id, b.projectId));
  const onInvoice = input.lines.filter((l) => l.amountPaise - l.recoveredPaise > 0);
  const title = input.kind === 'final' ? `Final bill under ${b.bookingNo}` : `Running bill ${billNo} under ${b.bookingNo}`;
  const invoice = await createSalesInvoice(
    tx,
    {
      partyId: b.clientPartyId,
      projectId: b.projectId,
      invoiceDate: input.billDate,
      // Construction services are supplied where the property is.
      placeOfSupply: project!.stateCode,
      notes: title,
      lines: onInvoice.map((l) => ({
        description: `${TRADE_LABEL[l.line.trade]}: ${l.line.description}, ${numberText(l.qty)} ${TRADE_UNIT_LABEL[l.line.unit]} at ${formatINR(l.line.ratePaise)} (${l.basis})${l.recoveredPaise > 0 ? `, less ${formatINR(l.recoveredPaise)} billed in advance` : ''}`.slice(0, 300),
        // The list's SAC as kept on the quote; the booking's one GST rate (CA to confirm).
        sac: l.line.sac ?? DEFAULT_SAC,
        taxablePaise: l.amountPaise - l.recoveredPaise,
        gstBps: b.gstBps,
      })),
    },
    actor,
    audit,
  );
  const gross = input.lines.reduce((s, l) => s + l.amountPaise, 0);
  const recovered = input.lines.reduce((s, l) => s + l.recoveredPaise, 0);
  const [row] = await tx
    .insert(worksBills)
    .values({
      bookingId: b.id,
      billNo,
      kind: input.kind,
      billDate: input.billDate,
      salesInvoiceId: invoice.id,
      grossPaise: gross,
      advanceRecoveredPaise: recovered,
      taxablePaise: gross - recovered,
      unsignedReason: input.unsignedReason,
      requestId: input.requestId ?? null,
      requestFingerprint: input.fingerprint ?? null,
      createdBy: actor.id,
    })
    .returning({ id: worksBills.id });
  await tx.insert(worksBillLines).values(
    input.lines.map((l) => ({
      worksBillId: row!.id,
      jobLineId: l.line.id,
      qty: l.qty,
      ratePaise: l.line.ratePaise,
      amountPaise: l.amountPaise,
      recoveredPaise: l.recoveredPaise,
      invoiceLineNo: onInvoice.includes(l) ? onInvoice.indexOf(l) + 1 : null,
    })),
  );
  const bill = await getWorksBill(tx, row!.id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'works_bills', entityId: row!.id, after: bill });
  return bill;
}

/** The fingerprint of a running bill request: the same request id with other details is another bill. */
export function runningBillFingerprint(bookingId: string, input: RunningBillCreate, actorId: string): string {
  return createHash('sha256')
    .update(JSON.stringify({
      actorId: actorId.toLowerCase(),
      bookingId: bookingId.toLowerCase(),
      billDate: input.billDate,
      lines: input.lines?.map((l) => ({ jobLineId: l.jobLineId.toLowerCase(), qty: milliToQty(qtyToMilli(l.qty)) })) ?? null,
      unsignedReason: input.unsignedReason?.trim() || null,
    }))
    .digest('hex');
}

/**
 * Raises a running bill on a locked works booking. A retry with the same request id returns the
 * first bill (`replayed`); the same id with other details is 409 WORKS_BILL_REQUEST_CHANGED.
 */
export async function createRunningBill(
  tx: Tx,
  lock: (tx: Tx, id: string) => Promise<{ id: string; bookingNo: string; stage: string; bookingDate: string; billingMode: string | null; clientPartyId: string; projectId: string; gstBps: number }>,
  bookingId: string,
  input: RunningBillCreate,
  actor: Actor,
  audit: AuditInfo = {},
): Promise<{ bill: WorksBillDetail; replayed: boolean }> {
  const requestId = input.requestId.toLowerCase();
  const fingerprint = runningBillFingerprint(bookingId, input, actor.id);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('works_bill_request'), hashtext(${`${actor.id.toLowerCase()}:${requestId}`}))`);
  const [saved] = await tx.select({ id: worksBills.id, fingerprint: worksBills.requestFingerprint }).from(worksBills).where(and(eq(worksBills.createdBy, actor.id), eq(worksBills.requestId, requestId)));
  if (saved) {
    if (saved.fingerprint !== fingerprint) throw conflict('WORKS_BILL_REQUEST_CHANGED');
    return { bill: await getWorksBill(tx, saved.id), replayed: true };
  }
  const b = await lock(tx, bookingId);
  await worksBooking(tx, bookingId);
  if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
  if (b.billingMode !== 'measurement') throw refuse('BOOKING_BILLED_BY_STAGES', 409);
  // 2.4: once the final account is signed, the rest is on its final bill.
  const [fa] = await tx.select({ status: worksFinalAccounts.status }).from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, bookingId));
  if (fa?.status === 'signed') throw refuse('WORKS_FINAL_ACCOUNT_SIGNED', 409);
  await assertBillDate(tx, input.billDate, b.bookingDate);
  const plan = await planRunningBill(tx, bookingId, input.billDate, input.lines);
  const taking = plan.lines.filter((l) => qtyToMilli(l.thisQty) > 0n);
  if (taking.length === 0) throw new DomainError('NOTHING_TO_BILL', 422, 'Nothing measured and verified up to the bill date is left to bill.');
  if (plan.taxablePaise <= 0) throw refuse('WORKS_BILL_COVERED_BY_ADVANCE', 422);
  const unsigned = plan.sheets.some((s) => !s.signed);
  const reason = input.unsignedReason?.trim() || null;
  if (unsigned && (!reason || reason.length < 5)) throw refuse('WORKS_BILL_UNSIGNED_REASON', 422);
  const byId = new Map((await jobLinesOf(tx, bookingId)).map((l) => [l.id, l]));
  const bill = await writeWorksBill(
    tx,
    b,
    {
      kind: 'running',
      billDate: input.billDate,
      unsignedReason: unsigned ? reason : null,
      requestId,
      fingerprint,
      lines: taking.map((l) => ({ line: byId.get(l.jobLineId)!, qty: l.thisQty, amountPaise: l.amountPaise, recoveredPaise: l.recoveredPaise, basis: `measured to ${dateText(l.lastMeasuredOn)}` })),
    },
    actor,
    audit,
  );
  return { bill, replayed: false };
}

/** Splits `recovered` over bill lines by amount (the final bill recovers what is left of the advance). */
export const recoveryOver = (amounts: number[], recovered: number) => splitByAmount(amounts, recovered);

// --- guards on what came before the bill ---------------------------------------------------------

/**
 * 1.4's cancel guard: a verified sheet is not cancelled while cancelling it would bring a job line's
 * measured total below what live bills took (409 JOB_MEASUREMENT_BILLED).
 */
registerJobMeasurementGuard({
  async beforeCancel(tx, measurementId) {
    const [m] = await tx.select({ bookingId: jobMeasurements.bookingId }).from(jobMeasurements).where(eq(jobMeasurements.id, measurementId));
    if (!m) return;
    // Review M-1: a running bill locks the booking too, so the two cannot read each other's work half done.
    await lockBooking(tx, m.bookingId);
    const mine = await tx
      .select({ jobLineId: jobMeasurementRows.jobLineId, qty: sql<string>`sum(${jobMeasurementRows.qty})::text` })
      .from(jobMeasurementRows)
      .where(eq(jobMeasurementRows.measurementId, measurementId))
      .groupBy(jobMeasurementRows.jobLineId);
    if (mine.length === 0) return;
    const progress = new Map((await jobProgress(tx, m.bookingId)).map((p) => [p.jobLineId, p]));
    const billed = await billedByLine(tx, m.bookingId);
    const lines = new Map((await jobLinesOf(tx, m.bookingId)).map((l) => [l.id, l]));
    for (const r of mine) {
      const left = qtyToMilli(progress.get(r.jobLineId)?.measuredQty ?? '0') - qtyToMilli(r.qty);
      if (left < qtyToMilli(billed.get(r.jobLineId)?.liveQty ?? '0')) {
        throw new DomainError('JOB_MEASUREMENT_BILLED', 409, ERROR_MESSAGES.JOB_MEASUREMENT_BILLED(lineName(lines.get(r.jobLineId)!)));
      }
    }
  },
});

/** 2.1: a works booking goes back to billing by stages only while no works bill is live. */
registerBillingModeLock(async (db, bookingId, to) => {
  if (to !== 'stages') return null;
  const [bill] = await db
    .select({ billNo: worksBills.billNo, kind: worksBills.kind })
    .from(worksBills)
    .innerJoin(salesInvoices, eq(salesInvoices.id, worksBills.salesInvoiceId))
    .where(and(eq(worksBills.bookingId, bookingId), ne(salesInvoices.status, 'cancelled')))
    .orderBy(asc(worksBills.billNo))
    .limit(1);
  if (!bill) return null;
  return bill.kind === 'final' ? 'The final bill is raised' : `Running bill ${bill.billNo} is raised`;
});

