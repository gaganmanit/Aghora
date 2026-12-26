import type { FastifyInstance } from 'fastify';
import { and, asc, between, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { attendance } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { dailyReports, dprHindrances, dprManpower } from '../db/schema/site.js';
import { dprSummary } from '../site/summary.js';

const REPORTED = ['submitted', 'posted'] as const;

function minusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

async function blockersOpenOn(db: DbOrTx, ids: string[], date: string) {
  if (!ids.length) return [];
  return db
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
    .where(
      and(
        inArray(dailyReports.projectId, ids),
        inArray(dailyReports.status, REPORTED),
        lte(dailyReports.reportDate, date),
        or(isNull(dprHindrances.resolvedAt), sql`(${dprHindrances.resolvedAt} at time zone 'Asia/Kolkata')::date > ${date}::date`),
      ),
    )
    .orderBy(asc(dailyReports.reportDate), asc(dprHindrances.lineNo));
}

/**
 * Design 7, "Site day": for each active site the user may see, the day's report, direct labour
 * from attendance (present, half day, absent, outside the site boundary), contractor labour from
 * the submitted or reviewed report, open blockers, material checks and the last seven days.
 * `projectIds` limits it to a supervisor's sites, who also gets no review list. No money.
 */
export async function siteDay(db: DbOrTx, date: string, projectIds?: string[], today = todayIst()) {
  const s = await dprSummary(db, projectIds, date);
  const ids = s.projects.map((p) => p.projectId);
  const isToday = date === today;
  // A past date shows the blockers open at the end of that day: reported by then and not yet
  // resolved (resolved on a later IST day, or still open now).
  const blockers = isToday ? s.blockers : await blockersOpenOn(db, ids, date);
  const materialChecks = isToday ? s.variances : s.variances.filter((v) => v.reportDate <= date);

  const direct = ids.length
    ? await db
        .select({
          projectId: attendance.projectId,
          status: attendance.status,
          n: sql<number>`count(*)::int`,
          outside: sql<number>`(count(*) filter (where ${attendance.outsideGeofence}))::int`,
        })
        .from(attendance)
        .where(and(inArray(attendance.projectId, ids), eq(attendance.date, date)))
        .groupBy(attendance.projectId, attendance.status)
    : [];
  // Direct lines on a report copy attendance, so only contractor lines are counted here.
  const contractor = ids.length
    ? await db
        .select({
          projectId: dailyReports.projectId,
          contractorId: dprManpower.contractorId,
          contractorName: parties.name,
          trade: dprManpower.trade,
          headcount: sql<number>`sum(${dprManpower.headcount})::int`,
        })
        .from(dprManpower)
        .innerJoin(dailyReports, eq(dailyReports.id, dprManpower.dprId))
        .innerJoin(parties, eq(parties.id, dprManpower.contractorId))
        .where(and(inArray(dailyReports.projectId, ids), eq(dailyReports.reportDate, date), inArray(dailyReports.status, REPORTED), eq(dprManpower.source, 'contractor')))
        .groupBy(dailyReports.projectId, dprManpower.contractorId, parties.name, dprManpower.trade)
        .orderBy(asc(parties.name), asc(dprManpower.trade))
    : [];
  const week = ids.length
    ? await db
        .select({ projectId: dailyReports.projectId, reportDate: dailyReports.reportDate })
        .from(dailyReports)
        .where(and(inArray(dailyReports.projectId, ids), between(dailyReports.reportDate, minusDays(date, 6), date), inArray(dailyReports.status, REPORTED)))
    : [];
  const last = ids.length
    ? await db
        .selectDistinctOn([dailyReports.projectId], { projectId: dailyReports.projectId, id: dailyReports.id, date: dailyReports.reportDate })
        .from(dailyReports)
        .where(and(inArray(dailyReports.projectId, ids), lte(dailyReports.reportDate, date), inArray(dailyReports.status, REPORTED)))
        .orderBy(dailyReports.projectId, desc(dailyReports.reportDate))
    : [];
  const review =
    projectIds || !ids.length
      ? []
      : await db
          .select({ id: dailyReports.id, docNo: dailyReports.docNo, projectId: dailyReports.projectId, projectCode: projects.code, reportDate: dailyReports.reportDate })
          .from(dailyReports)
          .innerJoin(projects, eq(projects.id, dailyReports.projectId))
          .where(and(inArray(dailyReports.projectId, ids), eq(dailyReports.status, 'submitted')))
          .orderBy(asc(dailyReports.reportDate), asc(projects.code))
          .limit(50);

  const lastOf = (projectId: string) => {
    const l = last.find((r) => r.projectId === projectId);
    return l ? { id: l.id, date: l.date } : null;
  };
  const days = Array.from({ length: 7 }, (_, i) => minusDays(date, 6 - i));
  const sites = s.projects.map((p) => {
    const marks = direct.filter((d) => d.projectId === p.projectId);
    const count = (status: string) => marks.find((d) => d.status === status)?.n ?? 0;
    const lines = contractor.filter((c) => c.projectId === p.projectId).map(({ projectId: _, ...line }) => line);
    const reported = !!p.today && p.today.status !== 'draft';
    return {
      projectId: p.projectId,
      code: p.code,
      name: p.name,
      report: p.today,
      reported,
      direct: marks.length
        ? { present: count('P'), halfDay: count('H'), absent: count('A'), outsideGeofence: marks.reduce((n, d) => n + d.outside, 0) }
        : null,
      contractors: reported && lines.length
        ? { headcount: lines.reduce((n, l) => n + l.headcount, 0), firms: new Set(lines.map((l) => l.contractorId)).size, lines }
        : null,
      openBlockers: isToday ? p.openBlockers : blockers.filter((b) => b.projectId === p.projectId).length,
      materialChecks: materialChecks.filter((v) => v.projectId === p.projectId).length,
      days: days.map((d) => ({ date: d, reported: week.some((r) => r.projectId === p.projectId && r.reportDate === d) })),
      lastReport: lastOf(p.projectId),
    };
  });
  // Not reported first, then the most blockers, then by code.
  sites.sort((a, b) => Number(a.reported) - Number(b.reported) || b.openBlockers - a.openBlockers || a.code.localeCompare(b.code));

  return {
    date,
    isToday,
    activeProjects: s.activeProjects,
    reported: sites.filter((x) => x.reported).length,
    // A half day counts as one person.
    peopleRecorded: sites.reduce((n, x) => n + (x.direct ? x.direct.present + x.direct.halfDay : 0) + (x.contractors?.headcount ?? 0), 0),
    openBlockers: isToday ? s.openBlockers : blockers.length,
    hoursLostOpen: isToday ? s.hoursLostOpen : blockers.reduce((n, b) => n + Number(b.hoursLost ?? 0), 0),
    awaitingReview: projectIds ? null : s.awaitingReview,
    sites,
    blockers: blockers.slice(0, 50),
    materialChecks,
    review: projectIds ? null : review,
  };
}

const siteDayQuery = z
  .object({ date: dateSchema.optional() })
  .strict()
  .refine((q) => !q.date || q.date <= todayIst(), { message: 'Pick today or an earlier day', path: ['date'] });

export async function siteDayRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/dashboard/site-day', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const date = siteDayQuery.parse(req.query).date ?? todayIst();
    const scope = req.user.role === 'supervisor' ? req.user.projectIds : undefined;
    return app.db.transaction((tx) => siteDay(tx, date, scope), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });
}
