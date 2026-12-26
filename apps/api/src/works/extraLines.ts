import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  ERROR_MESSAGES,
  milliToQty,
  qtyToMilli,
  qtyValuePaise,
  TRADE_UNIT_LABEL,
  type BookingExtraLineInput,
  type ExtraLine,
  type JobLine,
  type Trade,
  type TradeUnit,
} from '@aghora/shared';
import type { DbOrTx, Tx } from '../db/client.js';
import { bookingExtraLines, jobLines, jobMeasurementRows, jobMeasurements, tradeRates } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { notFound } from '../sales/common.js';
import { billedByLine } from './bills.js';
import { addJobLines, jobLinesOf } from './jobLines.js';
import { jobProgress } from './measurements.js';

/**
 * Pass 12, 3.1: an extra by quantity. Each line is from the trade rate list (its selling rate copied
 * and editable here; the list is never written), typed, or a reduction of a job line. Agreeing the
 * extra adds its positive lines to the job (`addJobLines`) and its reductions lower their lines'
 * agreed quantity (`jobLinesOf`), so the running bill (2.2) measures and bills them with no change.
 */

type Code = keyof typeof ERROR_MESSAGES & string;
const refuse = (code: Code, status = 422) => new DomainError(code, status, ERROR_MESSAGES[code] as string);
const numberText = (milli: bigint) => Number(milliToQty(milli)).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const lineName = (l: Pick<JobLine, 'lineNo' | 'description'>) => `Line ${l.lineNo} (${l.description})`;

export type ExtraLineRow = Omit<typeof bookingExtraLines.$inferInsert, 'extraId'>;

/** Per job line of the booking, the most it may be lowered to: verified measured or billed on a live bill, whichever is more. */
async function doneByLine(db: DbOrTx, bookingId: string): Promise<Map<string, bigint>> {
  const progress = await jobProgress(db, bookingId);
  const billed = await billedByLine(db, bookingId);
  return new Map(
    progress.map((p) => {
      const measured = qtyToMilli(p.measuredQty);
      const was = qtyToMilli(billed.get(p.jobLineId)?.liveQty ?? '0');
      return [p.jobLineId, measured > was ? measured : was];
    }),
  );
}

/** Refuses a reduction that would take a line's agreed quantity below what is measured or billed. */
async function assertReductions(db: DbOrTx, bookingId: string, lessByLine: Map<string, bigint>, lines: JobLine[]): Promise<void> {
  if (lessByLine.size === 0) return;
  const done = await doneByLine(db, bookingId);
  for (const [lineId, less] of lessByLine) {
    const l = lines.find((x) => x.id === lineId)!;
    const after = qtyToMilli(l.agreedQty) - less;
    const least = done.get(lineId) ?? 0n;
    if (after < least) {
      throw new DomainError('EXTRA_REDUCES_BELOW_DONE', 422, ERROR_MESSAGES.EXTRA_REDUCES_BELOW_DONE(lineName(l), `${numberText(least)} ${TRADE_UNIT_LABEL[l.unit]}`));
    }
  }
}

/**
 * Checks the lines of a new extra on a works booking and works out each line's trade, unit, rates,
 * SAC, GST and amount. 422 when a reduction names no line of the job, when a typed line lacks its
 * trade, unit or rate, when a reduction goes below what is measured or billed, or when the lines
 * add up to zero or less (that is a credit).
 */
export async function prepareExtraLines(tx: Tx, bookingId: string, input: readonly BookingExtraLineInput[]): Promise<{ rows: ExtraLineRow[]; amountPaise: number }> {
  const job = await jobLinesOf(tx, bookingId);
  const rateIds = [...new Set(input.map((l) => l.tradeRateId).filter((x): x is string => !!x))];
  const rates = rateIds.length ? await tx.select().from(tradeRates).where(inArray(tradeRates.id, rateIds)) : [];
  const rateById = new Map(rates.map((r) => [r.id, r]));
  const less = new Map<string, bigint>();
  const rows: ExtraLineRow[] = input.map((l, i) => {
    const milli = qtyToMilli(l.qty);
    if (l.reducesJobLineId) {
      const line = job.find((j) => j.id === l.reducesJobLineId!.toLowerCase());
      if (!line) throw refuse('EXTRA_REDUCES_UNKNOWN_LINE');
      less.set(line.id, (less.get(line.id) ?? 0n) + milli);
      return {
        lineNo: i + 1, tradeRateId: null, reducesJobLineId: line.id, trade: line.trade, description: l.description, unit: line.unit,
        qty: milliToQty(-milli), ratePaise: line.ratePaise, listRatePaise: null, costRatePaise: line.costRatePaise, sac: line.sac, gstBps: line.gstBps,
        amountPaise: qtyValuePaise(-milli, line.ratePaise),
      };
    }
    if (l.tradeRateId) {
      const r = rateById.get(l.tradeRateId.toLowerCase());
      if (!r) throw notFound('Trade rate');
      // Review M-3: a line the owner retired is not priced onto a new extra (the quotation's rule).
      if (!r.active) throw new DomainError('TRADE_RATE_INACTIVE', 422, ERROR_MESSAGES.TRADE_RATE_INACTIVE(i + 1));
      const rate = l.ratePaise ?? r.sellRatePaise;
      if (!rate) throw refuse('EXTRA_LINE_INCOMPLETE');
      return {
        lineNo: i + 1, tradeRateId: r.id, reducesJobLineId: null, trade: r.trade, description: l.description, unit: r.unit,
        qty: milliToQty(milli), ratePaise: rate, listRatePaise: r.sellRatePaise, costRatePaise: r.costRatePaise, sac: r.sac, gstBps: r.gstBps,
        amountPaise: qtyValuePaise(milli, rate),
      };
    }
    if (!l.trade || !l.unit || !l.ratePaise) throw refuse('EXTRA_LINE_INCOMPLETE');
    return {
      lineNo: i + 1, tradeRateId: null, reducesJobLineId: null, trade: l.trade as Trade, description: l.description, unit: l.unit as TradeUnit,
      qty: milliToQty(milli), ratePaise: l.ratePaise, listRatePaise: null, costRatePaise: null, sac: null, gstBps: null,
      amountPaise: qtyValuePaise(milli, l.ratePaise),
    };
  });
  const amountPaise = rows.reduce((s, r) => s + r.amountPaise, 0);
  if (amountPaise <= 0) throw refuse('EXTRA_NOT_ABOVE_ZERO');
  await assertReductions(tx, bookingId, less, job);
  return { rows, amountPaise };
}

/** The lines of the given extras, by extra, in line order. Our cost is left out unless `withCost`. */
export async function extraLinesOf(db: DbOrTx, extraIds: readonly string[], withCost: boolean): Promise<Map<string, ExtraLine[]>> {
  const out = new Map<string, ExtraLine[]>();
  if (extraIds.length === 0) return out;
  const rows = await db.select().from(bookingExtraLines).where(inArray(bookingExtraLines.extraId, [...extraIds])).orderBy(asc(bookingExtraLines.extraId), asc(bookingExtraLines.lineNo));
  for (const r of rows) {
    const line: ExtraLine = {
      id: r.id, lineNo: r.lineNo, tradeRateId: r.tradeRateId, reducesJobLineId: r.reducesJobLineId, trade: r.trade, description: r.description, unit: r.unit,
      qty: milliToQty(qtyToMilli(r.qty)), ratePaise: r.ratePaise, listRatePaise: r.listRatePaise, sac: r.sac, gstBps: r.gstBps, amountPaise: r.amountPaise,
      ...(withCost ? { costRatePaise: r.costRatePaise } : {}),
    };
    out.set(r.extraId, [...(out.get(r.extraId) ?? []), line]);
  }
  return out;
}

/** Our cost of an extra's lines (null when a line has no cost), for the owner and the manager. */
export function extraCostPaise(lines: readonly ExtraLine[]): number | null {
  if (lines.some((l) => l.costRatePaise == null)) return null;
  return lines.reduce((s, l) => s + qtyValuePaise(qtyToMilli(l.qty), l.costRatePaise!), 0);
}

/** The extra has lines by quantity. */
export async function hasExtraLines(db: DbOrTx, extraId: string): Promise<boolean> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(bookingExtraLines).where(eq(bookingExtraLines.extraId, extraId));
  return (r?.n ?? 0) > 0;
}

/**
 * On agreement: checks the reductions again (work may have been measured since the extra was
 * proposed), then adds each positive line to the job. Returns the new job line ids.
 */
export async function agreeExtraLines(tx: Tx, bookingId: string, extraId: string): Promise<string[]> {
  const rows = await tx.select().from(bookingExtraLines).where(eq(bookingExtraLines.extraId, extraId)).orderBy(asc(bookingExtraLines.lineNo));
  if (rows.length === 0) return [];
  const less = new Map<string, bigint>();
  for (const r of rows) if (r.reducesJobLineId) less.set(r.reducesJobLineId, (less.get(r.reducesJobLineId) ?? 0n) - qtyToMilli(r.qty));
  await assertReductions(tx, bookingId, less, await jobLinesOf(tx, bookingId));
  return addJobLines(
    tx,
    bookingId,
    rows
      .filter((r) => !r.reducesJobLineId)
      .map((r) => ({ extraLineId: r.id, trade: r.trade, description: r.description, unit: r.unit, qty: milliToQty(qtyToMilli(r.qty)), ratePaise: r.ratePaise, costRatePaise: r.costRatePaise, sac: r.sac, gstBps: r.gstBps })),
  );
}

/**
 * Before an agreed extra with lines is withdrawn: 409 EXTRA_LINES_MEASURED when a job line it added
 * is on a measurement that is not cancelled. Once withdrawn, `jobLinesOf` leaves its lines out and
 * its reductions no longer count.
 */
export async function assertExtraWithdrawable(tx: Tx, extraId: string): Promise<void> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(jobMeasurementRows)
    .innerJoin(jobMeasurements, eq(jobMeasurements.id, jobMeasurementRows.measurementId))
    .innerJoin(jobLines, eq(jobLines.id, jobMeasurementRows.jobLineId))
    .innerJoin(bookingExtraLines, eq(bookingExtraLines.id, jobLines.extraLineId))
    .where(and(eq(bookingExtraLines.extraId, extraId), ne(jobMeasurements.status, 'cancelled')));
  if ((r?.n ?? 0) > 0) throw refuse('EXTRA_LINES_MEASURED', 409);
}
