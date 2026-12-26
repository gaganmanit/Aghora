import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { curingDates, curingTickSchema, ERROR_MESSAGES, propsOutSchema, type CementKind, type PropsElement } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { concreteCubeSamples as pours, curingDays } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';

/**
 * Pass 13, 1.5 (research QA1): curing and props-out dates after a pour. A pour is the cube
 * register's record; its cement kind gives the curing date (pour date + the days in Settings)
 * and its element the props-out date. The days come only from Settings and are empty until the
 * engineer fills them; nothing is taken from IS 456 by the app. The site ticks each day's curing;
 * a day missed raises curing_due. Props out before the date asks for the engineer's name and why.
 */
type CuringSetting = Partial<Record<CementKind, number | null>> | null;
type PropsSetting = Partial<Record<PropsElement, number | null>> | null;
export interface CuringDays { curing: CuringSetting; props: PropsSetting }

const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));
const notFound = () => new DomainError('CUBE_NOT_FOUND', 404, ERROR_MESSAGES.CUBE_NOT_FOUND);
/** Pours older than this are not looked at by the curing page or the alert. */
const LOOK_BACK_DAYS = 90;

export async function curingSettings(db: DbOrTx): Promise<CuringDays> {
  const [curing, props] = await Promise.all([
    getSetting<CuringSetting>(db, 'quality.curing_days').catch(() => null),
    getSetting<PropsSetting>(db, 'quality.props_out_days').catch(() => null),
  ]);
  return { curing, props };
}
const anySet = (s: CuringDays) => [...Object.values(s.curing ?? {}), ...Object.values(s.props ?? {})].some((v) => v != null);

/** The dates a pour is saved with (cube create or a change of cement kind). */
export async function datesForPour(db: DbOrTx, pour: { castOn: string; element: string; cementKind: CementKind | null }) {
  const s = await curingSettings(db);
  return curingDates(pour, s.curing, s.props);
}

type PourRow = Pick<typeof pours.$inferSelect, 'id' | 'projectId' | 'castOn' | 'element' | 'cementKind' | 'curingUntil' | 'propsOutAfter'>;
/** A pour's dates as saved, or from today's Settings where it was saved before they were set. */
function effective(p: PourRow, s: CuringDays) {
  const now = curingDates(p, s.curing, s.props);
  return { curingUntil: p.curingUntil ?? now.curingUntil, propsOutAfter: p.propsOutAfter ?? now.propsOutAfter };
}

/** Days from the day after the pour up to the curing date and before `today` that have no tick. */
function missedDays(castOn: string, curingUntil: string | null, ticked: Set<string>, today: string): string[] {
  if (!curingUntil) return [];
  const out: string[] = [];
  for (let d = plusDays(castOn, 1); d <= curingUntil && d < today; d = plusDays(d, 1)) if (!ticked.has(d)) out.push(d);
  return out;
}

/** Pours on these sites (all, for the office) cast in the last LOOK_BACK_DAYS, with ticks, missed days and props out. */
export async function curingPage(db: DbOrTx, projectIds: string[] | null, today: string = todayIst()) {
  const s = await curingSettings(db);
  if (projectIds && projectIds.length === 0) return { daysSet: anySet(s), ask: anySet(s) ? null : ERROR_MESSAGES.CURING_NOT_SET, pours: [] };
  const rows = await db
    .select({
      id: pours.id, projectId: pours.projectId, projectCode: projects.code, castOn: pours.castOn, element: pours.element, grade: pours.grade,
      cementKind: pours.cementKind, curingUntil: pours.curingUntil, propsOutAfter: pours.propsOutAfter, propsOutOn: pours.propsOutOn,
      propsOutEngineer: pours.propsOutEngineer, propsOutReason: pours.propsOutReason,
    })
    .from(pours)
    .innerJoin(projects, eq(projects.id, pours.projectId))
    .where(and(gte(pours.castOn, plusDays(today, -LOOK_BACK_DAYS)), projectIds ? inArray(pours.projectId, projectIds) : undefined))
    .orderBy(asc(pours.castOn), asc(pours.element));
  const ticks = rows.length
    ? await db.select({ sampleId: curingDays.sampleId, date: curingDays.date }).from(curingDays).where(inArray(curingDays.sampleId, rows.map((r) => r.id)))
    : [];
  return {
    daysSet: anySet(s),
    ask: anySet(s) ? null : ERROR_MESSAGES.CURING_NOT_SET,
    pours: rows.map((r) => {
      const dates = effective(r, s);
      const ticked = new Set(ticks.filter((t) => t.sampleId === r.id).map((t) => t.date));
      return { ...r, ...dates, ticked: [...ticked].sort(), missed: missedDays(r.castOn, dates.curingUntil, ticked, today), curingDone: !!dates.curingUntil && dates.curingUntil < today };
    }),
  };
}
export type CuringPour = Awaited<ReturnType<typeof curingPage>>['pours'][number];

/** Pass 13, 1.5: curing days missed on a site's pours up to `date` (for the site-day card). */
export async function curingMissed(db: DbOrTx, projectId: string, date: string = todayIst()): Promise<number> {
  const page = await curingPage(db, [projectId], date);
  return page.pours.reduce((n, p) => n + p.missed.length, 0);
}

function siteOf(user: AuthUser, projectId: string) {
  if (user.role === 'supervisor' && !user.projectIds.includes(projectId)) throw notFound();
}

async function loadPour(db: DbOrTx, id: string, user: AuthUser, lock = false) {
  const q = db.select().from(pours).where(eq(pours.id, id));
  const [p] = lock ? await q.for('update') : await q;
  if (!p) throw notFound();
  siteOf(user, p.projectId);
  return p;
}

const idParams = z.object({ id: z.string().uuid().transform((id) => id.toLowerCase()) });
const listQuery = z.object({ projectId: z.string().uuid().optional() }).strict();

export async function curingRoutes(app: FastifyInstance): Promise<void> {
  const recorders = [app.authenticate, requirePermission('quality.inspect')];

  app.get('/api/pours/curing', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = listQuery.parse(req.query);
    if (q.projectId) siteOf(req.user, q.projectId);
    const scope = q.projectId ? [q.projectId] : req.user.role === 'supervisor' ? req.user.projectIds : null;
    return curingPage(app.db, scope);
  });

  // A day's curing done: from the day after the pour up to the curing date, not in the future.
  app.post('/api/pours/:id/curing', { preHandler: recorders }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = curingTickSchema.parse(req.body);
    const result = await app.db.transaction(async (tx) => {
      const p = await loadPour(tx, id, req.user, true);
      const { curingUntil } = effective(p, await curingSettings(tx));
      if (!curingUntil || body.date <= p.castOn || body.date > curingUntil || body.date > todayIst()) {
        throw new DomainError('CURING_DAY_OUTSIDE', 422, ERROR_MESSAGES.CURING_DAY_OUTSIDE);
      }
      const [row] = await tx.insert(curingDays).values({ sampleId: id, date: body.date, doneBy: req.user.id, fileId: body.fileId ?? null }).onConflictDoNothing().returning();
      if (row) await writeAudit(tx, { ...auditContext(req), action: 'curing_tick', entity: 'concrete_cube_samples', entityId: id, after: row });
      return { created: !!row, sampleId: id, date: body.date };
    });
    return reply.status(result.created ? 201 : 200).send(result);
  });

  // Props out. Before the props-out date it asks for the engineer's name and the reason; it does not refuse.
  app.post('/api/pours/:id/props-out', { preHandler: recorders }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = propsOutSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      const p = await loadPour(tx, id, req.user, true);
      if (p.propsOutOn) throw new DomainError('PROPS_OUT_RECORDED', 409, ERROR_MESSAGES.PROPS_OUT_RECORDED);
      if (body.date < p.castOn) throw new DomainError('PROPS_OUT_BEFORE_POUR', 422, ERROR_MESSAGES.PROPS_OUT_BEFORE_POUR);
      if (body.date > todayIst()) throw new DomainError('CURING_DAY_OUTSIDE', 422, ERROR_MESSAGES.CURING_DAY_OUTSIDE);
      const { propsOutAfter } = effective(p, await curingSettings(tx));
      const early = !!propsOutAfter && body.date < propsOutAfter;
      if (early && (!body.engineerName || !body.reason)) {
        throw new DomainError('PROPS_OUT_ENGINEER', 422, ERROR_MESSAGES.PROPS_OUT_ENGINEER(dateText(propsOutAfter)));
      }
      const [after] = await tx
        .update(pours)
        .set({ propsOutOn: body.date, propsOutEngineer: body.engineerName ?? null, propsOutReason: body.reason ?? null, updatedAt: new Date() })
        .where(eq(pours.id, id))
        .returning();
      await writeAudit(tx, { ...auditContext(req), action: 'props_out', entity: 'concrete_cube_samples', entityId: id, before: { propsOutOn: null }, after: { propsOutOn: body.date, early, propsOutAfter, engineerName: body.engineerName ?? null, reason: body.reason ?? null } });
      return { id, propsOutOn: after!.propsOutOn, propsOutEngineer: after!.propsOutEngineer, propsOutReason: after!.propsOutReason, early };
    });
  });
}

/**
 * Source curing_due: a pour whose yesterday is within its curing days and has no tick. One item
 * per pour per day (entity "<pour id>:<date>"); a tick for that day resolves it. No money, so it
 * carries the site and the site's supervisor sees it.
 */
registerEscalationSource('curing_due', {
  label: 'Curing not recorded',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const yesterday = plusDays(today, -1);
    const s = await curingSettings(db);
    const rows = await db
      .select({ id: pours.id, projectId: pours.projectId, projectCode: projects.code, castOn: pours.castOn, element: pours.element, cementKind: pours.cementKind, curingUntil: pours.curingUntil, propsOutAfter: pours.propsOutAfter })
      .from(pours)
      .innerJoin(projects, eq(projects.id, pours.projectId))
      .where(and(isNotNull(pours.cementKind), sql`${pours.castOn} < ${yesterday}`, gte(pours.castOn, plusDays(today, -LOOK_BACK_DAYS))));
    const due = rows.filter((r) => {
      const { curingUntil } = effective(r, s);
      return !!curingUntil && yesterday <= curingUntil;
    });
    if (due.length === 0) return [];
    const ticked = await db
      .select({ sampleId: curingDays.sampleId })
      .from(curingDays)
      .where(and(inArray(curingDays.sampleId, due.map((r) => r.id)), eq(curingDays.date, yesterday)));
    const done = new Set(ticked.map((t) => t.sampleId));
    return due
      .filter((r) => !done.has(r.id))
      .map((r) => ({
        entityType: 'curing_day',
        entityId: `${r.id}:${yesterday}`,
        title: `Curing not recorded: ${r.projectCode} ${r.element}, poured ${dateText(r.castOn)}, for ${dateText(yesterday)}`,
        link: `/quality/curing?projectId=${r.projectId}`,
        projectId: r.projectId,
        since: startOfIstDay(today),
      }));
  },
});
