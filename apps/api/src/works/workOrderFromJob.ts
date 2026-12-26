import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { ERROR_MESSAGES, MEASURE_TYPE_OF_UNIT, type MbLineInput, type WoFromJob } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import type { AuthUser } from '../auth/guard.js';
import { createMeasurement, getMeasurement } from '../contracts/measurements.js';
import { createWorkOrder } from '../contracts/work-orders.js';
import type { AuditInfo } from '../contracts/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { measurementBooks, rateCardItems, workOrderItems, workOrders } from '../db/schema/contracts.js';
import { jobLines, jobMeasurementRows, jobMeasurements } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { worksBooking } from './jobLines.js';
import { registerJobMeasurementGuard } from './measurements.js';

/**
 * Pass 12, 4.2: a work order from a works job's lines. Each ticked line becomes a scope item priced
 * from one of the contractor's rate card items and linked to its job line; a rate above our cost
 * there needs a reason (createWorkOrder checks it). The order then goes through its own workflow.
 */
export async function workOrderFromJob(tx: Tx, bookingId: string, input: WoFromJob, actor: Actor, audit: AuditInfo) {
  const booking = await worksBooking(tx, bookingId);
  if (booking.stage === 'cancelled') throw new DomainError('UNKNOWN_REFERENCE', 422, 'This booking is cancelled');
  const ids = input.lines.map((l) => l.jobLineId);
  const own = await tx.select({ id: jobLines.id }).from(jobLines).where(and(eq(jobLines.bookingId, bookingId), inArray(jobLines.id, ids)));
  if (own.length !== new Set(ids).size) throw new DomainError('UNKNOWN_REFERENCE', 422, "A line ticked is not a line of this job");
  let rateCardId = input.rateCardId ?? null;
  if (!rateCardId) {
    const cards = await tx.selectDistinct({ id: rateCardItems.rateCardId }).from(rateCardItems).where(inArray(rateCardItems.id, input.lines.map((l) => l.rateItemId)));
    if (cards.length !== 1) throw new DomainError('BAD_RATE_ITEM', 422, "Pick every item from one of the contractor's rate cards");
    rateCardId = cards[0]!.id;
  }
  return createWorkOrder(
    tx,
    {
      contractorId: input.contractorId,
      projectId: booking.projectId,
      rateCardId,
      contractModel: input.contractModel,
      title: input.title,
      scope: input.scope ?? null,
      woDate: input.woDate,
      startDate: input.startDate ?? null,
      endDate: input.endDate ?? null,
      retentionBps: input.retentionBps,
      advancePaise: input.advancePaise,
      advanceRecoveryBps: input.advanceRecoveryBps,
      tdsSection: input.tdsSection,
      terms: input.terms ?? null,
      items: input.lines.map((l) => ({ rateItemId: l.rateItemId, qty: l.qty, ratePaise: l.ratePaise ?? null, jobLineId: l.jobLineId, overCostReason: l.overCostReason ?? null })),
      milestones: [],
    },
    actor,
    audit,
  );
}

/** The job lines an order's items do, by item. */
async function linkedItems(db: DbOrTx, woId: string) {
  return db
    .select({ itemId: workOrderItems.id, measureType: workOrderItems.measureType, jobLineId: workOrderItems.jobLineId })
    .from(workOrderItems)
    .where(and(eq(workOrderItems.workOrderId, woId)));
}

/**
 * The verified client measurements an order can copy: sheets of the works bookings whose lines the
 * order's items do, with a row on such a line, not yet copied to this order (a cancelled copy can be
 * made again).
 */
export async function copyableJobMeasurements(db: DbOrTx, woId: string) {
  const items = (await linkedItems(db, woId)).filter((i) => i.jobLineId);
  if (items.length === 0) return [];
  const lineIds = items.map((i) => i.jobLineId!);
  const sheets = await db
    .selectDistinct({ id: jobMeasurements.id, docNo: jobMeasurements.docNo, measuredOn: jobMeasurements.measuredOn, bookingId: jobMeasurements.bookingId })
    .from(jobMeasurements)
    .innerJoin(jobMeasurementRows, eq(jobMeasurementRows.measurementId, jobMeasurements.id))
    .where(and(eq(jobMeasurements.status, 'posted'), inArray(jobMeasurementRows.jobLineId, lineIds)))
    .orderBy(asc(jobMeasurements.measuredOn), asc(jobMeasurements.docNo));
  const copied = await db
    .select({ id: measurementBooks.jobMeasurementId })
    .from(measurementBooks)
    .where(and(eq(measurementBooks.workOrderId, woId), ne(measurementBooks.status, 'cancelled')));
  const done = new Set(copied.map((c) => c.id));
  return sheets.filter((s) => !done.has(s.id));
}

/**
 * Copies a verified client measurement into a draft of the contractor's book for this order: one
 * row for each row whose job line an item of the order does in the same kind of unit, with the same
 * place, numbers, length, breadth, height and deduction. Rows of other lines are left out and named.
 * The draft follows his book's own workflow; the client sheet's photos meet its photo rule.
 */
export async function copyJobMeasurement(tx: Tx, woId: string, jobMeasurementId: string, user: AuthUser, audit: AuditInfo) {
  const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, woId)).for('update');
  if (!wo) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown work order');
  const [sheet] = await tx.select().from(jobMeasurements).where(eq(jobMeasurements.id, jobMeasurementId));
  if (!sheet || sheet.status !== 'posted' || sheet.projectId !== wo.projectId) throw new DomainError('UNKNOWN_REFERENCE', 422, "Pick a verified client measurement of this order's site");
  const [already] = await tx
    .select({ id: measurementBooks.id })
    .from(measurementBooks)
    .where(and(eq(measurementBooks.workOrderId, woId), eq(measurementBooks.jobMeasurementId, jobMeasurementId), ne(measurementBooks.status, 'cancelled')));
  if (already) throw new DomainError('JOB_MEASUREMENT_COPIED', 409, ERROR_MESSAGES.JOB_MEASUREMENT_COPIED);
  const items = await linkedItems(tx, woId);
  const rows = await tx
    .select({ row: jobMeasurementRows, lineNo: jobLines.lineNo, description: jobLines.description, unit: jobLines.unit })
    .from(jobMeasurementRows)
    .innerJoin(jobLines, eq(jobLines.id, jobMeasurementRows.jobLineId))
    .where(eq(jobMeasurementRows.measurementId, jobMeasurementId))
    .orderBy(asc(jobMeasurementRows.rowNo));
  const lines: MbLineInput[] = [];
  const leftOut = new Map<number, { lineNo: number; description: string; rows: number }>();
  for (const r of rows) {
    const item = items.find((i) => i.jobLineId === r.row.jobLineId && i.measureType === MEASURE_TYPE_OF_UNIT[r.unit]);
    if (!item) {
      const o = leftOut.get(r.lineNo) ?? { lineNo: r.lineNo, description: r.description, rows: 0 };
      o.rows += 1;
      leftOut.set(r.lineNo, o);
      continue;
    }
    const direct = item.measureType === 'direct';
    lines.push({
      woItemId: item.itemId,
      location: r.row.place,
      description: null,
      nos: r.row.nos,
      length: r.row.length,
      breadth: r.row.breadth,
      height: r.row.height,
      qty: direct ? r.row.qty.replace('-', '') : null,
      deduction: r.row.deduction,
    });
  }
  if (lines.length === 0) throw new DomainError('NOTHING_TO_COPY', 422, ERROR_MESSAGES.NOTHING_TO_COPY);
  // His book cannot be dated before his order, or after today.
  const mbDate = sheet.measuredOn < wo.woDate ? wo.woDate : sheet.measuredOn > todayIst() ? todayIst() : sheet.measuredOn;
  const made = await createMeasurement(tx, { workOrderId: woId, mbDate, notes: `Copied from the client's measurement ${sheet.docNo ?? ''}`.trim(), lines }, user, audit);
  await tx.update(measurementBooks).set({ jobMeasurementId }).where(eq(measurementBooks.id, made.id));
  return { measurement: await getMeasurement(tx, made.id), leftOut: [...leftOut.values()].sort((a, b) => a.lineNo - b.lineNo) };
}

/**
 * Review M-7: a client sheet is not cancelled while a contractor's book copied from it is live (409
 * JOB_MEASUREMENT_COPIED_LIVE): his book, and any RA bill from it, would rest on a cancelled sheet.
 */
registerJobMeasurementGuard({
  async beforeCancel(tx, measurementId) {
    const [copy] = await tx
      .select({ id: measurementBooks.id })
      .from(measurementBooks)
      .where(and(eq(measurementBooks.jobMeasurementId, measurementId), ne(measurementBooks.status, 'cancelled')))
      .limit(1);
    if (copy) throw new DomainError('JOB_MEASUREMENT_COPIED_LIVE', 409, ERROR_MESSAGES.JOB_MEASUREMENT_COPIED_LIVE);
  },
});
