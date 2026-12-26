import { qualityWorklistRoutes } from './worklist.js';
import type { FastifyInstance } from 'fastify';
import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { dlpTickets, handovers, qaInspections, rectifications, snags, warranties } from '../db/schema/quality.js';
import { getSetting } from '../masters/settings.js';

const query = z.object({ asOf: dateSchema.optional(), days: z.coerce.number().int().min(7).max(366).optional() });

function plusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Quality figures for dashboards: the inspection pass rate over the last `days` (90 by default,
 * signed-off inspections, first attempts and re-inspections alike), failed inspections still
 * open, snags and DLP tickets open (and overdue), fixes waiting for a check, handovers
 * awaiting issue, and warranties ending within the alert window (60 days by default).
 */
export async function qualitySummary(db: DbOrTx, asOf = todayIst(), days = 90) {
  const since = plusDays(asOf, -days + 1);
  const [insp] = await db
    .select({
      total: sql<number>`count(*)::int`,
      passed: sql<number>`(count(*) filter (where ${qaInspections.result} = 'pass'))::int`,
    })
    .from(qaInspections)
    .where(and(eq(qaInspections.status, 'posted'), gte(qaInspections.inspectionDate, since), lte(qaInspections.inspectionDate, asOf)));
  const openFails = await db
    .select({ id: qaInspections.id, docNo: qaInspections.docNo, projectCode: projects.code, stage: qaInspections.stage, location: qaInspections.location, milestone: qaInspections.milestone, inspectionDate: qaInspections.inspectionDate, status: qaInspections.status })
    .from(qaInspections)
    .innerJoin(projects, eq(projects.id, qaInspections.projectId))
    .where(and(eq(qaInspections.result, 'fail'), isNull(qaInspections.resolvedBy), inArray(qaInspections.status, ['submitted', 'posted'])))
    .orderBy(qaInspections.inspectionDate);
  const [awaitingSignoff] = await db.select({ n: sql<number>`count(*)::int` }).from(qaInspections).where(eq(qaInspections.status, 'submitted'));
  const [snag] = await db
    .select({
      open: sql<number>`(count(*) filter (where ${snags.status} = 'open'))::int`,
      fixed: sql<number>`(count(*) filter (where ${snags.status} = 'fixed'))::int`,
      critical: sql<number>`(count(*) filter (where ${snags.status} <> 'closed' and ${snags.severity} = 'critical'))::int`,
      overdue: sql<number>`(count(*) filter (where ${snags.status} = 'open' and ${snags.dueDate} < ${asOf}))::int`,
    })
    .from(snags);
  const [ticket] = await db
    .select({
      open: sql<number>`(count(*) filter (where ${dlpTickets.status} = 'open'))::int`,
      fixed: sql<number>`(count(*) filter (where ${dlpTickets.status} = 'fixed'))::int`,
      overdue: sql<number>`(count(*) filter (where ${dlpTickets.status} = 'open' and ${dlpTickets.dueDate} < ${asOf}))::int`,
    })
    .from(dlpTickets);
  const [fixes] = await db.select({ n: sql<number>`count(*)::int` }).from(rectifications).where(eq(rectifications.status, 'submitted'));
  const [ho] = await db
    .select({
      awaitingIssue: sql<number>`(count(*) filter (where ${handovers.status} = 'submitted'))::int`,
      issued: sql<number>`(count(*) filter (where ${handovers.status} = 'posted'))::int`,
      inDlp: sql<number>`(count(*) filter (where ${handovers.status} = 'posted' and ${handovers.dlpEndsOn} >= ${asOf}))::int`,
    })
    .from(handovers);
  const alertDays = await getSetting<number>(db, 'warranty.alert_days');
  const expiring = await db
    .select({ id: warranties.id, item: warranties.item, unit: warranties.unit, projectCode: projects.code, endsOn: warranties.endsOn })
    .from(warranties)
    .innerJoin(projects, eq(projects.id, warranties.projectId))
    .where(and(eq(warranties.active, true), gte(warranties.endsOn, asOf), lte(warranties.endsOn, plusDays(asOf, alertDays))))
    .orderBy(warranties.endsOn);
  const total = insp?.total ?? 0;
  return {
    asOf,
    inspections: {
      periodDays: days,
      signedOff: total,
      passed: insp?.passed ?? 0,
      /** Percent of signed-off inspections in the period that passed (null when none). */
      passRatePct: total > 0 ? Math.round(((insp?.passed ?? 0) * 1000) / total) / 10 : null,
      openFails: openFails.length,
      openFailList: openFails.slice(0, 10),
      awaitingSignoff: awaitingSignoff?.n ?? 0,
    },
    snags: { open: snag?.open ?? 0, awaitingCheck: snag?.fixed ?? 0, critical: snag?.critical ?? 0, overdue: snag?.overdue ?? 0 },
    dlpTickets: { open: ticket?.open ?? 0, awaitingCheck: ticket?.fixed ?? 0, overdue: ticket?.overdue ?? 0 },
    fixesAwaitingCheck: fixes?.n ?? 0,
    handovers: { awaitingIssue: ho?.awaitingIssue ?? 0, issued: ho?.issued ?? 0, unitsInDlp: ho?.inDlp ?? 0 },
    warranties: { alertDays, expiring: expiring.length, expiringList: expiring.slice(0, 10) },
  };
}

/** GET /api/quality/summary?asOf=&days= (owner, manager, accountant). */
export async function qualitySummaryRoutes(app: FastifyInstance): Promise<void> {
  await app.register(qualityWorklistRoutes);
  app.get('/api/quality/summary', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const q = query.parse(req.query);
    return qualitySummary(app.db, q.asOf ?? todayIst(), q.days ?? 90);
  });
}
