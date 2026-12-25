import { and, asc, desc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { type Trade, type TradeUnit } from '@aghora/shared';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookingExtras, bookings, jobLines, jobMeasurementRows, jobMeasurements, quotationLineMeasures, quotations } from '../db/schema/sales.js';
import { dailyReports, dprWork } from '../db/schema/site.js';
import { notFound } from '../sales/common.js';
import { jobLinesOf, worksBooking } from './jobLines.js';
import { jobProgress } from './measurements.js';

/**
 * Pass 12, 1.6: what a works job includes, for the site. The list of jobs and one job's scope are
 * built from field lists with no rate, amount, cost or bill, for every role (ruling 4); the office
 * reads money elsewhere (Group 4's list, Group 2's bills).
 */

/** A supervisor sees the jobs of their sites; the office every job. Cancelled bookings are not jobs. */
export async function listJobs(db: DbOrTx, user: Pick<AuthUser, 'role' | 'projectIds'>) {
  if (user.role === 'supervisor' && user.projectIds.length === 0) return [];
  const rows = await db
    .select({
      bookingId: bookings.id,
      bookingNo: bookings.bookingNo,
      bookingDate: bookings.bookingDate,
      clientName: parties.name,
      projectId: projects.id,
      projectCode: projects.code,
      projectName: projects.name,
      siteAddress: projects.siteAddress,
    })
    .from(bookings)
    .innerJoin(quotations, eq(quotations.id, bookings.quotationId))
    .innerJoin(projects, eq(projects.id, bookings.projectId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .where(and(eq(quotations.kind, 'works'), ne(bookings.stage, 'cancelled'), user.role === 'supervisor' ? inArray(bookings.projectId, user.projectIds) : undefined))
    .orderBy(desc(bookings.bookingDate), desc(bookings.createdAt));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.bookingId);
  const lines = await db
    .select({
      bookingId: jobLines.bookingId,
      trade: jobLines.trade,
      measured: sql<boolean>`exists (select 1 from job_measurement_rows r join job_measurements m on m.id = r.measurement_id where r.job_line_id = "job_lines"."id" and m.status = 'posted')`,
    })
    .from(jobLines)
    .where(inArray(jobLines.bookingId, ids))
    .orderBy(asc(jobLines.lineNo));
  return rows.map((r) => {
    const own = lines.filter((l) => l.bookingId === r.bookingId);
    return {
      ...r,
      // In line order, each trade once.
      trades: [...new Set(own.map((l) => l.trade as Trade))],
      lines: own.length,
      measuredLines: own.filter((l) => l.measured).length,
    };
  });
}

/**
 * One job for the site: the client and the address, then each line's number, trade, description,
 * unit, agreed, verified and waiting quantities, and the places named in its rows (the quotation's
 * and the measurement sheets'), and agreed extras by description. A supervisor not on the site, or a
 * cancelled booking, gets 404.
 */
export async function jobScope(db: DbOrTx, bookingId: string, user: Pick<AuthUser, 'role' | 'projectIds'>) {
  const b = await worksBooking(db, bookingId);
  if (b.stage === 'cancelled' || (user.role === 'supervisor' && !user.projectIds.includes(b.projectId))) throw notFound('Job');
  const [h] = await db
    .select({
      bookingId: bookings.id,
      bookingNo: bookings.bookingNo,
      stage: bookings.stage,
      clientName: parties.name,
      projectId: projects.id,
      projectCode: projects.code,
      projectName: projects.name,
      siteAddress: projects.siteAddress,
    })
    .from(bookings)
    .innerJoin(projects, eq(projects.id, bookings.projectId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .where(eq(bookings.id, bookingId));
  const lines = await jobLinesOf(db, bookingId);
  const progress = new Map((await jobProgress(db, bookingId)).map((p) => [p.jobLineId, p]));
  const quoted = await db
    .select({ jobLineId: jobLines.id, place: quotationLineMeasures.place })
    .from(jobLines)
    .innerJoin(quotationLineMeasures, eq(quotationLineMeasures.quotationLineId, jobLines.quotationLineId))
    .where(eq(jobLines.bookingId, bookingId))
    .orderBy(asc(quotationLineMeasures.rowNo));
  const measured = await db
    .select({ jobLineId: jobMeasurementRows.jobLineId, place: jobMeasurementRows.place })
    .from(jobMeasurementRows)
    .innerJoin(jobMeasurements, eq(jobMeasurements.id, jobMeasurementRows.measurementId))
    .where(and(eq(jobMeasurements.bookingId, bookingId), ne(jobMeasurements.status, 'cancelled')))
    .orderBy(asc(jobMeasurements.measuredOn), asc(jobMeasurementRows.rowNo));
  const places = new Map<string, string[]>();
  for (const p of [...quoted, ...measured]) {
    const name = p.place?.trim();
    if (!name) continue;
    const list = places.get(p.jobLineId) ?? [];
    if (!list.some((x) => x.toLowerCase() === name.toLowerCase())) list.push(name);
    places.set(p.jobLineId, list);
  }
  // 1.7: the supervisor's rough figures from daily reports that are not drafts or cancelled. Never billed.
  const reported = await db
    .select({ jobLineId: dprWork.jobLineId, qty: sql<string>`coalesce(sum(${dprWork.qty}), 0)::numeric(14,3)::text` })
    .from(dprWork)
    .innerJoin(dailyReports, eq(dailyReports.id, dprWork.dprId))
    .innerJoin(jobLines, eq(jobLines.id, dprWork.jobLineId))
    .where(and(eq(jobLines.bookingId, bookingId), notInArray(dailyReports.status, ['draft', 'cancelled'])))
    .groupBy(dprWork.jobLineId);
  const fromReports = new Map(reported.map((r) => [r.jobLineId!, r.qty]));
  const extras = await db
    .select({ extraNo: bookingExtras.extraNo, description: bookingExtras.description })
    .from(bookingExtras)
    .where(and(eq(bookingExtras.bookingId, bookingId), eq(bookingExtras.status, 'agreed')))
    .orderBy(asc(bookingExtras.extraNo));
  return {
    ...h!,
    lines: lines.map((l) => {
      const p = progress.get(l.id)!;
      return {
        jobLineId: l.id,
        lineNo: l.lineNo,
        trade: l.trade as Trade,
        description: l.description,
        unit: l.unit as TradeUnit,
        agreedQty: p.agreedQty,
        measuredQty: p.measuredQty,
        waitingQty: p.waitingQty,
        lastMeasuredOn: p.lastMeasuredOn,
        places: places.get(l.id) ?? [],
        fromReportsQty: fromReports.get(l.id) ?? '0.000',
      };
    }),
    extras,
  };
}
export type JobScope = Awaited<ReturnType<typeof jobScope>>;
