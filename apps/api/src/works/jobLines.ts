import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { areaValuePaise, ERROR_MESSAGES, milliToQty, qtyToMilli, type JobLine, type Trade, type TradeUnit } from '@aghora/shared';
import type { DbOrTx, Tx } from '../db/client.js';
import { bookingChosenOptions, bookingExtraLines, bookingExtras, bookings, jobLines, quotationLines, quotations } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { areaOut, notFound } from '../sales/common.js';

/**
 * Pass 12, 1.1: a works booking's own lines. The convert route copies the accepted works quotation's
 * lines here once; an agreed extra (3.1) adds its lines after them. Nothing here writes the
 * quotation, its lines or the trade rate list: the job's lines are the booking's own record of what
 * the client accepted, so a later revision or list edit does not move them.
 */

/** 422 JOB_NOT_WORKS: every works route answers this for a booking that is not trade works. */
export const notWorks = () => new DomainError('JOB_NOT_WORKS', 422, ERROR_MESSAGES.JOB_NOT_WORKS);

/** The booking's quotation is a works quotation. */
export async function isWorksBooking(db: DbOrTx, bookingId: string): Promise<boolean> {
  const [r] = await db
    .select({ kind: quotations.kind })
    .from(bookings)
    .innerJoin(quotations, eq(quotations.id, bookings.quotationId))
    .where(eq(bookings.id, bookingId));
  return r?.kind === 'works';
}

/** The booking (404 when missing), refused with JOB_NOT_WORKS unless it is trade works. */
export async function worksBooking(db: DbOrTx, bookingId: string) {
  const [b] = await db
    .select({ id: bookings.id, bookingNo: bookings.bookingNo, stage: bookings.stage, projectId: bookings.projectId, clientPartyId: bookings.clientPartyId, kind: quotations.kind })
    .from(bookings)
    .leftJoin(quotations, eq(quotations.id, bookings.quotationId))
    .where(eq(bookings.id, bookingId));
  if (!b) throw notFound('Booking');
  if (b.kind !== 'works') throw notWorks();
  return b;
}

/**
 * Copies the booking's works quotation lines into job_lines (source 'quoted'), in line order, and
 * returns how many it added. A second call adds none (job_lines_quoted_unique). A turnkey booking
 * gets none.
 */
export async function createJobLines(tx: Tx, bookingId: string): Promise<number> {
  const rows = await tx.execute(sql`
    insert into ${jobLines} (booking_id, line_no, source, quotation_line_id, trade, description, unit, qty, rate_paise, cost_rate_paise, sac, gst_bps, amount_paise)
    select b.id, l.line_no, 'quoted', l.id, l.trade, l.description, l.unit, l.qty, l.rate_paise, l.cost_rate_paise, l.sac, l.gst_bps, l.amount_paise
    from ${bookings} b join ${quotations} q on q.id = b.quotation_id join ${quotationLines} l on l.quotation_id = q.id
    where b.id = ${bookingId} and q.kind = 'works'
      -- Pass 13, 2.1: an optional line becomes a job line only when the client took it at booking.
      and (not l.optional or exists (select 1 from ${bookingChosenOptions} c where c.booking_id = b.id and c.quotation_line_id = l.id))
    order by l.line_no
    on conflict (booking_id, quotation_line_id) where quotation_line_id is not null do nothing`);
  return rows.rowCount ?? 0;
}

export interface NewJobLine {
  extraLineId: string;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  qty: string;
  ratePaise: number;
  costRatePaise: number | null;
  sac: string | null;
  gstBps: number | null;
}

/** 3.1: adds lines of an agreed extra (source 'extra') after the booking's last line; returns their ids. */
export async function addJobLines(tx: Tx, bookingId: string, lines: readonly NewJobLine[]): Promise<string[]> {
  if (lines.length === 0) return [];
  // One writer at a time takes the next line numbers of a booking.
  await tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, bookingId)).for('update');
  const [last] = await tx.select({ n: sql<number>`coalesce(max(${jobLines.lineNo}), 0)::int` }).from(jobLines).where(eq(jobLines.bookingId, bookingId));
  const inserted = await tx
    .insert(jobLines)
    .values(lines.map((l, i) => ({ bookingId, lineNo: last!.n + i + 1, source: 'extra' as const, extraLineId: l.extraLineId, trade: l.trade, description: l.description, unit: l.unit, qty: l.qty, ratePaise: l.ratePaise, costRatePaise: l.costRatePaise, sac: l.sac, gstBps: l.gstBps, amountPaise: areaValuePaise(l.qty, l.ratePaise) })))
    .returning({ id: jobLines.id });
  return inserted.map((r) => r.id);
}

/**
 * The booking's job lines in line order, our cost included (the caller decides who sees it). 3.1:
 * a line's agreed quantity is its quantity less the reductions of agreed extras; the lines of a
 * withdrawn extra are left out.
 */
export async function jobLinesOf(db: DbOrTx, bookingId: string): Promise<JobLine[]> {
  const rows = await db
    .select({ line: jobLines, extraStatus: bookingExtras.status })
    .from(jobLines)
    .leftJoin(bookingExtraLines, eq(bookingExtraLines.id, jobLines.extraLineId))
    .leftJoin(bookingExtras, eq(bookingExtras.id, bookingExtraLines.extraId))
    .where(eq(jobLines.bookingId, bookingId))
    .orderBy(asc(jobLines.lineNo));
  const reductions = await db
    .select({ jobLineId: bookingExtraLines.reducesJobLineId, qty: sql<string>`sum(${bookingExtraLines.qty})::numeric(14,3)::text` })
    .from(bookingExtraLines)
    .innerJoin(bookingExtras, eq(bookingExtras.id, bookingExtraLines.extraId))
    .where(and(eq(bookingExtras.bookingId, bookingId), eq(bookingExtras.status, 'agreed'), isNotNull(bookingExtraLines.reducesJobLineId)))
    .groupBy(bookingExtraLines.reducesJobLineId);
  const less = new Map(reductions.map((r) => [r.jobLineId!, qtyToMilli(r.qty)]));
  return rows.filter((x) => x.extraStatus !== 'withdrawn').map(({ line: r }) => {
    const qty = areaOut(r.qty)!;
    const agreed = qtyToMilli(qty) + (less.get(r.id) ?? 0n);
    return {
      id: r.id,
      lineNo: r.lineNo,
      source: r.source,
      trade: r.trade,
      description: r.description,
      unit: r.unit,
      qty,
      agreedQty: milliToQty(agreed > 0n ? agreed : 0n),
      ratePaise: r.ratePaise,
      costRatePaise: r.costRatePaise,
      sac: r.sac,
      gstBps: r.gstBps,
      amountPaise: r.amountPaise,
      quotationLineId: r.quotationLineId,
      extraLineId: r.extraLineId,
    };
  });
}
