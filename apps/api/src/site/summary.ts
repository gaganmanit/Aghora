import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { items } from '../db/schema/procurement.js';
import { parties, projects } from '../db/schema/masters.js';
import { dailyReports, dprAlignments, dprHindrances } from '../db/schema/site.js';
import { qtyOut } from '../procurement/common.js';

function minusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Site reporting at a glance: for each active project, today's report and its status, the
 * last report date and open blockers; the open blockers oldest first; and the alignment
 * variances (over, under, nothing issued) of the last 7 days. `projectIds` limits it to a
 * supervisor's sites.
 */
export async function dprSummary(db: DbOrTx, projectIds?: string[], today = todayIst()) {
  const since = minusDays(today, 6);
  const scope = projectIds ? (projectIds.length ? inArray(projects.id, projectIds) : sql`false`) : undefined;
  const active = await db
    .select({ id: projects.id, code: projects.code, name: projects.name })
    .from(projects)
    .where(and(eq(projects.status, 'active'), scope))
    .orderBy(asc(projects.code));
  const ids = active.map((p) => p.id);
  const live = ne(dailyReports.status, 'cancelled');

  const todays = ids.length
    ? await db
        .select({ id: dailyReports.id, projectId: dailyReports.projectId, status: dailyReports.status, docNo: dailyReports.docNo })
        .from(dailyReports)
        .where(and(inArray(dailyReports.projectId, ids), eq(dailyReports.reportDate, today), live))
    : [];
  const last = ids.length
    ? await db
        .select({ projectId: dailyReports.projectId, lastDate: sql<string>`max(${dailyReports.reportDate})::text` })
        .from(dailyReports)
        .where(and(inArray(dailyReports.projectId, ids), inArray(dailyReports.status, ['submitted', 'posted'])))
        .groupBy(dailyReports.projectId)
    : [];
  const week = ids.length
    ? await db
        .select({ projectId: dailyReports.projectId, n: sql<number>`count(*)::int` })
        .from(dailyReports)
        .where(and(inArray(dailyReports.projectId, ids), gte(dailyReports.reportDate, since), inArray(dailyReports.status, ['submitted', 'posted'])))
        .groupBy(dailyReports.projectId)
    : [];

  const blockers = ids.length
    ? await db
        .select({
          id: dprHindrances.id,
          dprId: dprHindrances.dprId,
          projectId: dailyReports.projectId,
          projectCode: projects.code,
          reportDate: dailyReports.reportDate,
          category: dprHindrances.category,
          description: dprHindrances.description,
          hoursLost: dprHindrances.hoursLost,
        })
        .from(dprHindrances)
        .innerJoin(dailyReports, eq(dailyReports.id, dprHindrances.dprId))
        .innerJoin(projects, eq(projects.id, dailyReports.projectId))
        .where(and(inArray(dailyReports.projectId, ids), eq(dprHindrances.status, 'open'), inArray(dailyReports.status, ['submitted', 'posted'])))
        .orderBy(asc(dailyReports.reportDate), asc(dprHindrances.lineNo))
    : [];

  const variances = ids.length
    ? await db
        .select({
          dprId: dailyReports.id,
          projectId: dailyReports.projectId,
          projectCode: projects.code,
          reportDate: dailyReports.reportDate,
          contractorId: dprAlignments.contractorId,
          contractorName: parties.name,
          itemName: items.name,
          uom: items.uom,
          normNames: dprAlignments.normNames,
          expectedQty: dprAlignments.expectedQty,
          actualQty: dprAlignments.actualQty,
          varianceBps: dprAlignments.varianceBps,
          flag: dprAlignments.flag,
        })
        .from(dprAlignments)
        .innerJoin(dailyReports, eq(dailyReports.id, dprAlignments.dprId))
        .innerJoin(projects, eq(projects.id, dailyReports.projectId))
        .innerJoin(items, eq(items.id, dprAlignments.itemId))
        .leftJoin(parties, eq(parties.id, dprAlignments.contractorId))
        .where(
          and(
            inArray(dailyReports.projectId, ids),
            gte(dailyReports.reportDate, since),
            inArray(dailyReports.status, ['submitted', 'posted']),
            inArray(dprAlignments.flag, ['over', 'under', 'no_issue']),
          ),
        )
        .orderBy(desc(dailyReports.reportDate), asc(projects.code))
    : [];

  const projectsOut = active.map((p) => {
    const t = todays.find((r) => r.projectId === p.id);
    return {
      projectId: p.id,
      code: p.code,
      name: p.name,
      today: t ? { id: t.id, status: t.status, docNo: t.docNo } : null,
      submittedToday: !!t && t.status !== 'draft',
      lastReportDate: last.find((r) => r.projectId === p.id)?.lastDate ?? null,
      reportsLast7Days: week.find((r) => r.projectId === p.id)?.n ?? 0,
      openBlockers: blockers.filter((b) => b.projectId === p.id).length,
      variances7Days: variances.filter((v) => v.projectId === p.id).length,
    };
  });

  return {
    asOf: today,
    since,
    activeProjects: active.length,
    submittedToday: projectsOut.filter((p) => p.submittedToday).length,
    missingToday: projectsOut.filter((p) => !p.submittedToday).length,
    awaitingReview: ids.length
      ? (
          await db
            .select({ n: sql<number>`count(*)::int` })
            .from(dailyReports)
            .where(and(inArray(dailyReports.projectId, ids), eq(dailyReports.status, 'submitted')))
        )[0]!.n
      : 0,
    openBlockers: blockers.length,
    hoursLostOpen: blockers.reduce((s, b) => s + Number(b.hoursLost ?? 0), 0),
    variances7Days: variances.length,
    projects: projectsOut,
    blockers: blockers.slice(0, 50),
    variances: variances.slice(0, 50).map((v) => ({ ...v, expectedQty: qtyOut(v.expectedQty)!, actualQty: qtyOut(v.actualQty)! })),
  };
}

export async function dprSummaryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/dpr/summary', { preHandler: app.authenticate }, async (req) =>
    dprSummary(app.db, req.user.role === 'supervisor' ? req.user.projectIds : undefined),
  );
}
