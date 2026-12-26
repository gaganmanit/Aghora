import type { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, headcountAnswerSchema } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { headcountAnswers } from '../db/schema/labour.js';
import { projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';

/**
 * Pass 11, 3.6 (research L2): a site can pass ten workers in its first week without anyone being
 * told to ask about registration. The first day a project's headcount reaches
 * `labour.headcount_watch`, one ticket asks the manager (then the owner) to ask the labour
 * consultant; recording the answer closes it for good.
 *
 * Claude's call (the owner can change it): the count is direct labour present plus the contractors'
 * workers on that day's daily report, since the Code's establishment counts workers employed
 * directly or through a contractor. Whether they count for this firm is for the consultant or the CA.
 */

const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));

/**
 * Per project and day: labourers marked present (P or H) plus contractors' workers on a live daily
 * report. Review M-8: the filters are applied inside each scan, so a reading for one site, or up to
 * one day, reads only that site's rows and those days.
 */
const dayCounts = (f: { projectId?: string; from?: string; to?: string } = {}) => sql`
  select project_id, day, sum(n)::int as n from (
    select a.project_id, a.date as day, count(*)::int as n
      from attendance a where a.status in ('P', 'H')
       ${f.projectId ? sql`and a.project_id = ${f.projectId}` : sql``}
       ${f.from ? sql`and a.date >= ${f.from}::date` : sql``}
       ${f.to ? sql`and a.date <= ${f.to}::date` : sql``}
     group by a.project_id, a.date
    union all
    select d.project_id, d.report_date as day, sum(m.headcount)::int as n
      from dpr_manpower m join daily_reports d on d.id = m.dpr_id
     where m.source = 'contractor' and d.status not in ('draft', 'cancelled')
       ${f.projectId ? sql`and d.project_id = ${f.projectId}` : sql``}
       ${f.from ? sql`and d.report_date >= ${f.from}::date` : sql``}
       ${f.to ? sql`and d.report_date <= ${f.to}::date` : sql``}
     group by d.project_id, d.report_date
  ) c group by project_id, day`;

const idParams = z.object({ id: z.string().uuid() });

/** The headcount of a project on a day (see dayCounts). */
export async function headcountOn(db: DbOrTx, projectId: string, date: string): Promise<number> {
  const r = await db.execute<{ n: number }>(sql`select coalesce(sum(n), 0)::int as n from (${dayCounts({ projectId, from: date, to: date })}) x`);
  return Number(r.rows[0]?.n ?? 0);
}

async function watchOf(db: DbOrTx): Promise<number> {
  return (await getSetting<number | null>(db, 'labour.headcount_watch').catch(() => null)) ?? 10;
}

/** The first day each project (or one) reached the watch, with that day's count. */
async function firstReached(db: DbOrTx, watch: number, projectId?: string, to?: string) {
  const r = await db.execute<{ project_id: string; code: string; day: string; n: number }>(sql`
    select distinct on (x.project_id) x.project_id, p.code, to_char(x.day, 'YYYY-MM-DD') as day, x.n
      from (${dayCounts({ projectId, to })}) x join projects p on p.id = x.project_id
     where x.n >= ${watch}
     order by x.project_id, x.day`);
  return r.rows.map((row) => ({ projectId: row.project_id, code: row.code, day: row.day, n: Number(row.n) }));
}

registerEscalationSource('headcount_reached', {
  label: 'Headcount may need a registration',
  async list(db, _rule, now) {
    const watch = await watchOf(db);
    const today = todayIst(now);
    const answered = new Set((await db.select({ id: headcountAnswers.projectId }).from(headcountAnswers)).map((a) => a.id));
    const active = new Set((await db.select({ id: projects.id }).from(projects).where(eq(projects.status, 'active'))).map((p) => p.id));
    return (await firstReached(db, watch, undefined, today))
      .filter((r) => active.has(r.projectId) && !answered.has(r.projectId) && r.day <= today)
      .map((r) => ({
        entityType: 'project',
        entityId: r.projectId,
        title: `${r.code}: ${r.n} workers on ${dateText(r.day)}. Ask your labour consultant about registration.`,
        link: `/labour/headcount/${r.projectId}`,
        projectId: r.projectId,
        since: startOfIstDay(r.day),
      }));
  },
});

export async function headcountRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const answerers = [app.authenticate, requireRole('owner', 'manager')];

  app.get('/api/projects/:id/headcount', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [project] = await app.db.select({ id: projects.id, code: projects.code, name: projects.name }).from(projects).where(eq(projects.id, id));
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
    const watch = await watchOf(app.db);
    const [reached] = await firstReached(app.db, watch, project.id);
    const [answer] = await app.db.select().from(headcountAnswers).where(eq(headcountAnswers.projectId, project.id));
    return { project, watch, reachedOn: reached?.day ?? null, reachedCount: reached?.n ?? null, answer: answer ?? null };
  });

  app.post('/api/projects/:id/headcount-answer', { preHandler: answerers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = headcountAnswerSchema.parse(req.body);
    const saved = await app.db.transaction(async (tx) => {
      const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).for('update');
      if (!project) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
      const [done] = await tx.select().from(headcountAnswers).where(eq(headcountAnswers.projectId, project.id));
      if (done) throw new DomainError('HEADCOUNT_ANSWERED', 409, ERROR_MESSAGES.HEADCOUNT_ANSWERED);
      const watch = await watchOf(tx);
      const [reached] = await firstReached(tx, watch, project.id);
      if (!reached) throw new DomainError('HEADCOUNT_NOT_REACHED', 409, ERROR_MESSAGES.HEADCOUNT_NOT_REACHED(watch));
      if (body.answeredOn < reached.day) throw new DomainError('HEADCOUNT_ANSWER_BEFORE', 422, ERROR_MESSAGES.HEADCOUNT_ANSWER_BEFORE(dateText(reached.day)));
      if (body.answeredOn > todayIst()) throw new DomainError('HEADCOUNT_ANSWER_FUTURE', 422, ERROR_MESSAGES.HEADCOUNT_ANSWER_FUTURE);
      const [row] = await tx
        .insert(headcountAnswers)
        .values({ projectId: project.id, reachedOn: reached.day, answer: body.answer, answeredOn: body.answeredOn, answeredBy: req.user.id })
        .returning();
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'headcount_answers', entityId: project.id, after: { ...row, reachedCount: reached.n, watch } });
      // Only this source's ticket: other sources may raise tickets on the project too.
      await tx
        .update(escalationTickets)
        .set({ status: 'resolved', resolvedAt: new Date(), resolution: 'Answered: registration asked about' })
        .where(and(eq(escalationTickets.source, 'headcount_reached'), eq(escalationTickets.entityId, project.id), eq(escalationTickets.status, 'open')));
      return row!;
    });
    return reply.status(201).send(saved);
  });
}
