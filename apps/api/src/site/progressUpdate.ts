import type { FastifyInstance } from 'fastify';
import { and, asc, between, desc, eq, inArray, like, ne } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema, trimQty } from '@aghora/shared';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { workOrderMilestones, workOrders } from '../db/schema/contracts.js';
import { attachments } from '../db/schema/files.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { dailyReports, dprWork } from '../db/schema/site.js';
import { DomainError } from '../errors.js';
import { todayIst } from '../approvals/workflow.js';
import { nextStages } from './stagePlan.js';

/** YYYY-MM-DD plus `n` days. */
function shiftDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const MAX_PHOTOS = 12;
const MAX_DAYS = 31;
const SHARED = ['submitted', 'verified', 'posted'] as const;
const params = z.object({ id: z.string().uuid() });
const query = z.object({ from: dateSchema.optional(), to: dateSchema.optional() });

/** "Brickwork, Ground floor: 12 cum (40% done)": one line of a report, in the client's words. */
function workLine(l: { activity: string; location: string | null; qty: string | null; uom: string | null; pctComplete: number | null }) {
  return `${l.activity}${l.location ? `, ${l.location}` : ''}${l.qty && l.uom ? `: ${trimQty(l.qty)} ${l.uom}` : ''}${l.pctComplete !== null ? ` (${l.pctComplete}% done)` : ''}`;
}

/**
 * What the client hears about a week on site: work by day from submitted daily reports, stages
 * (work order milestones) done, up to 12 site photos (latest first) and the turnkey client's
 * mobile for WhatsApp. No money, rates or contractor payments.
 */
export async function progressUpdate(db: DbOrTx, projectId: string, from: string, to: string) {
  const [project] = await db.select({ code: projects.code, name: projects.name }).from(projects).where(eq(projects.id, projectId));
  if (!project) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
  const reports = await db
    .select({ id: dailyReports.id, date: dailyReports.reportDate })
    .from(dailyReports)
    .where(and(eq(dailyReports.projectId, projectId), between(dailyReports.reportDate, from, to), inArray(dailyReports.status, [...SHARED])));
  const ids = reports.map((r) => r.id);
  const lines = ids.length
    ? await db
        .select({ dprId: dprWork.dprId, activity: dprWork.activity, location: dprWork.location, qty: dprWork.qty, uom: dprWork.uom, pctComplete: dprWork.pctComplete })
        .from(dprWork)
        .where(inArray(dprWork.dprId, ids))
        .orderBy(asc(dprWork.lineNo))
    : [];
  const dateOf = new Map(reports.map((r) => [r.id, r.date]));
  const days: Array<{ date: string; work: string[] }> = [];
  for (let d = from; d <= to; d = shiftDays(d, 1)) days.push({ date: d, work: [] });
  const byDate = new Map(days.map((d) => [d.date, d]));
  for (const l of lines) byDate.get(dateOf.get(l.dprId)!)?.work.push(workLine(l));
  const firstLine = new Map<string, string>();
  for (const l of lines) if (!firstLine.has(l.dprId)) firstLine.set(l.dprId, l.activity);

  const photos = ids.length
    ? await db
        .select({ id: attachments.id, docId: attachments.docId })
        .from(attachments)
        .where(and(eq(attachments.docType, 'dpr'), inArray(attachments.docId, ids), like(attachments.mime, 'image/%')))
        .orderBy(desc(attachments.at))
        .limit(MAX_PHOTOS)
    : [];
  const stagesDone = await db
    .select({ name: workOrderMilestones.name, date: workOrderMilestones.achievedOn })
    .from(workOrderMilestones)
    .innerJoin(workOrders, eq(workOrders.id, workOrderMilestones.workOrderId))
    .where(and(eq(workOrders.projectId, projectId), eq(workOrderMilestones.status, 'achieved'), between(workOrderMilestones.achievedOn, from, to)))
    .orderBy(asc(workOrderMilestones.achievedOn), asc(workOrderMilestones.name));
  const [client] = await db
    .select({ name: parties.name, mobile: parties.phone })
    .from(bookings)
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .where(and(eq(bookings.projectId, projectId), eq(bookings.kind, 'turnkey'), ne(bookings.stage, 'cancelled')))
    .orderBy(desc(bookings.bookingDate))
    .limit(1);
  return {
    project,
    from,
    to,
    days,
    stagesDone: stagesDone.map((s) => ({ name: s.name, date: s.date! })),
    photos: photos.map((p) => ({ id: p.id, caption: firstLine.get(p.docId) ?? 'Site photo', date: dateOf.get(p.docId)! })),
    // Pass 8, 3.8: "Next stages: First floor slab, planned 15 Jan".
    nextStages: await nextStages(db, projectId),
    client: client ?? null,
  };
}

/** The office prints or shares the week's update; supervisors do not (403). */
export async function progressUpdateRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:id/progress-update', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = params.parse(req.params);
    const q = query.parse(req.query);
    const to = q.to ?? todayIst();
    const from = q.from ?? shiftDays(to, -6);
    if (from > to) throw new DomainError('BAD_DATE', 422, 'The start date is after the end date');
    if (shiftDays(from, MAX_DAYS - 1) < to) throw new DomainError('BAD_DATE', 422, `An update covers at most ${MAX_DAYS} days`);
    return progressUpdate(app.db, id, from, to);
  });
}
