import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  CUBE_FCK,
  cubeDueDates,
  cubeSampleCreateSchema,
  cubeSamplePatchSchema,
  cubeSamplesExpected,
  cubeStatus,
  ERROR_MESSAGES,
  type CubeGrade,
} from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { concreteCubeSamples as cubes, pourGrnLines, qaInspections } from '../db/schema/quality.js';
import { grnLines, grns, items } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { datesForPour } from './curing.js';

/**
 * Pass 8, 4.3 (research QA1): the concrete cube register. A sample is cast on a date for an
 * element and grade; its 7-day and 28-day results are each the average of three cubes. The
 * 28-day result alone decides: below fck is "Below grade" until the engineer's action is
 * recorded. No money, so supervisors record results on their own sites.
 */

const notFound = () => new DomainError('CUBE_NOT_FOUND', 404, ERROR_MESSAGES.CUBE_NOT_FOUND);
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));
/** Days after casting that a missing 28-day result is late: day 28 plus two days to test and enter it. */
const DUE_AFTER_DAYS = 30;

/** A supervisor sees only their own sites; another site is "not found", as if it did not exist. */
function siteOf(user: AuthUser, projectId: string) {
  if (user.role === 'supervisor' && !user.projectIds.includes(projectId)) throw notFound();
}

const actor = users;
const columns = {
  id: cubes.id,
  projectId: cubes.projectId,
  projectCode: projects.code,
  inspectionId: cubes.inspectionId,
  castOn: cubes.castOn,
  element: cubes.element,
  grade: cubes.grade,
  volumeCum: cubes.volumeCum,
  samples: cubes.samples,
  result7Mpa: cubes.result7Mpa,
  result28Mpa: cubes.result28Mpa,
  tested28On: cubes.tested28On,
  actionNote: cubes.actionNote,
  actionByName: actor.name,
  actionAt: cubes.actionAt,
  // Pass 13, 1.5: the cement and the curing and props-out dates.
  cementKind: cubes.cementKind,
  curingUntil: cubes.curingUntil,
  propsOutAfter: cubes.propsOutAfter,
  propsOutOn: cubes.propsOutOn,
  createdAt: cubes.createdAt,
  updatedAt: cubes.updatedAt,
};
function present<T extends { grade: CubeGrade; castOn: string; volumeCum: string; result7Mpa: string | null; result28Mpa: string | null }>(r: T) {
  const volume = Number(r.volumeCum);
  return {
    ...r,
    fckMpa: CUBE_FCK[r.grade],
    samplesExpected: cubeSamplesExpected(volume),
    ...cubeDueDates(r.castOn),
    status: cubeStatus(r),
  };
}
export type CubeSample = ReturnType<typeof present> & { deliveries: PourDelivery[] };

function base(db: DbOrTx) {
  return db.select(columns).from(cubes).innerJoin(projects, eq(projects.id, cubes.projectId)).leftJoin(actor, eq(actor.id, cubes.actionBy));
}

/** Pass 13, 1.6: the delivery lines a pour named, with brand and batch (no money). */
async function deliveriesOf(db: DbOrTx, ids: string[]) {
  if (ids.length === 0) return new Map<string, PourDelivery[]>();
  const rows = await db
    .select({
      sampleId: pourGrnLines.sampleId,
      grnLineId: grnLines.id,
      grnId: grns.id,
      grnNo: grns.docNo,
      grnDate: grns.grnDate,
      itemName: items.name,
      brand: grnLines.brand,
      grade: grnLines.grade,
      batch: grnLines.batch,
      certificateFileId: grnLines.certificateFileId,
    })
    .from(pourGrnLines)
    .innerJoin(grnLines, eq(grnLines.id, pourGrnLines.grnLineId))
    .innerJoin(grns, eq(grns.id, grnLines.grnId))
    .innerJoin(items, eq(items.id, grnLines.itemId))
    .where(inArray(pourGrnLines.sampleId, ids))
    .orderBy(asc(grns.grnDate), asc(items.name));
  const out = new Map<string, PourDelivery[]>();
  for (const { sampleId, ...r } of rows) out.set(sampleId, [...(out.get(sampleId) ?? []), r]);
  return out;
}
export interface PourDelivery { grnLineId: string; grnId: string; grnNo: string | null; grnDate: string; itemName: string; brand: string | null; grade: string | null; batch: string | null; certificateFileId: string | null }

export async function listCubeSamples(db: DbOrTx, where: SQL | undefined) {
  const rows = (await base(db).where(where).orderBy(desc(cubes.castOn), asc(cubes.element))).map(present);
  const named = await deliveriesOf(db, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, deliveries: named.get(r.id) ?? [] }));
}

async function getCube(db: DbOrTx, id: string) {
  const [row] = await listCubeSamples(db, eq(cubes.id, id));
  if (!row) throw notFound();
  return row;
}

const listQuery = z.object({ projectId: z.string().uuid().optional(), inspectionId: z.string().uuid().optional() }).strict();
const idParams = z.object({ id: z.string().uuid() });

export async function cubeRoutes(app: FastifyInstance): Promise<void> {
  const recorders = [app.authenticate, requirePermission('quality.inspect')];

  app.get('/api/cube-samples', { preHandler: app.authenticate }, async (req, reply) => {
    const q = listQuery.parse(req.query);
    if (q.projectId) siteOf(req.user, q.projectId);
    const own = req.user.role === 'supervisor' ? req.user.projectIds : null;
    if (own && own.length === 0) return [];
    reply.header('cache-control', 'no-store');
    return listCubeSamples(app.db, and(
      q.projectId ? eq(cubes.projectId, q.projectId) : undefined,
      q.inspectionId ? eq(cubes.inspectionId, q.inspectionId) : undefined,
      own ? inArray(cubes.projectId, own) : undefined,
    ));
  });

  app.post('/api/cube-samples', { preHandler: recorders }, async (req, reply) => {
    const body = cubeSampleCreateSchema.parse(req.body);
    siteOf(req.user, body.projectId);
    if (body.castOn > todayIst()) throw new DomainError('CUBE_CAST_FUTURE', 422, ERROR_MESSAGES.CUBE_CAST_FUTURE);
    const id = await app.db.transaction(async (tx) => {
      const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, body.projectId));
      if (!project) throw notFound();
      if (body.inspectionId) {
        const [insp] = await tx.select({ projectId: qaInspections.projectId }).from(qaInspections).where(eq(qaInspections.id, body.inspectionId));
        if (!insp || insp.projectId !== body.projectId) throw new DomainError('CUBE_INSPECTION_PROJECT', 422, ERROR_MESSAGES.CUBE_INSPECTION_PROJECT);
      }
      // Pass 13, 1.5: the curing and props-out dates from the engineer's days in Settings.
      const dates = await datesForPour(tx, { castOn: body.castOn, element: body.element, cementKind: body.cementKind ?? null });
      const [row] = await tx.insert(cubes).values({ ...body, cementKind: body.cementKind ?? null, ...dates, inspectionId: body.inspectionId ?? null, createdBy: req.user.id }).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'concrete_cube_samples', entityId: row!.id, after: row });
      return row!.id;
    });
    return reply.status(201).send(await getCube(app.db, id));
  });

  // Pass 13, 1.6: posted delivery lines at the pour's site, up to the pour date, that it may name.
  app.get('/api/cube-samples/:id/delivery-options', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const [pour] = await app.db.select().from(cubes).where(eq(cubes.id, id));
    if (!pour) throw notFound();
    siteOf(req.user, pour.projectId);
    return app.db
      .select({ grnLineId: grnLines.id, grnNo: grns.docNo, grnDate: grns.grnDate, itemName: items.name, brand: grnLines.brand, batch: grnLines.batch, needsCertificate: items.needsCertificate })
      .from(grnLines)
      .innerJoin(grns, eq(grns.id, grnLines.grnId))
      .innerJoin(items, eq(items.id, grnLines.itemId))
      .where(and(eq(grns.projectId, pour.projectId), eq(grns.status, 'posted'), lte(grns.grnDate, pour.castOn), gte(grns.grnDate, plusDays(pour.castOn, -90))))
      .orderBy(desc(items.needsCertificate), desc(grns.grnDate), asc(items.name));
  });

  // Pass 13, 1.6: the delivery lines (cement, steel) the pour used; replaces the list.
  app.put('/api/cube-samples/:id/deliveries', { preHandler: recorders }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { grnLineIds } = z.object({ grnLineIds: z.array(z.string().uuid().transform((v) => v.toLowerCase())).max(50) }).strict().parse(req.body);
    await app.db.transaction(async (tx) => {
      const [pour] = await tx.select().from(cubes).where(eq(cubes.id, id)).for('update');
      if (!pour) throw notFound();
      siteOf(req.user, pour.projectId);
      const unique = [...new Set(grnLineIds)];
      if (unique.length) {
        const found = await tx
          .select({ id: grnLines.id })
          .from(grnLines)
          .innerJoin(grns, eq(grns.id, grnLines.grnId))
          .where(and(inArray(grnLines.id, unique), eq(grns.projectId, pour.projectId), eq(grns.status, 'posted')));
        if (found.length !== unique.length) throw new DomainError('POUR_DELIVERY_SITE', 422, ERROR_MESSAGES.POUR_DELIVERY_SITE);
      }
      const before = (await tx.select().from(pourGrnLines).where(eq(pourGrnLines.sampleId, id))).map((r) => r.grnLineId);
      await tx.delete(pourGrnLines).where(eq(pourGrnLines.sampleId, id));
      if (unique.length) await tx.insert(pourGrnLines).values(unique.map((grnLineId) => ({ sampleId: id, grnLineId })));
      await writeAudit(tx, { ...auditContext(req), action: 'pour_deliveries', entity: 'concrete_cube_samples', entityId: id, before: { grnLineIds: before }, after: { grnLineIds: unique } });
    });
    return getCube(app.db, id);
  });

  app.patch('/api/cube-samples/:id', { preHandler: recorders }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = cubeSamplePatchSchema.parse(req.body);
    await app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(cubes).where(eq(cubes.id, id)).for('update');
      if (!before) throw notFound();
      siteOf(req.user, before.projectId);
      const set: Partial<typeof cubes.$inferInsert> = { updatedAt: new Date() };
      const results = 'result7Mpa' in patch || 'result28Mpa' in patch || 'tested28On' in patch;
      if (results) {
        if (before.actionNote) throw new DomainError('CUBE_ACTION_RECORDED', 409, ERROR_MESSAGES.CUBE_ACTION_RECORDED);
        if (patch.result7Mpa !== undefined) set.result7Mpa = patch.result7Mpa ?? null;
        if (patch.result28Mpa !== undefined) set.result28Mpa = patch.result28Mpa ?? null;
        const result28 = set.result28Mpa !== undefined ? set.result28Mpa : before.result28Mpa;
        const tested = patch.tested28On !== undefined ? patch.tested28On : before.tested28On;
        set.tested28On = result28 == null ? null : (tested ?? todayIst());
        if (set.tested28On && set.tested28On < before.castOn) throw new DomainError('CUBE_TEST_BEFORE_CAST', 422, ERROR_MESSAGES.CUBE_TEST_BEFORE_CAST);
      }
      if (patch.cementKind !== undefined) {
        set.cementKind = patch.cementKind ?? null;
        Object.assign(set, await datesForPour(tx, { castOn: before.castOn, element: before.element, cementKind: set.cementKind }));
      }
      if (patch.actionNote !== undefined) {
        if (req.user.role !== 'owner' && req.user.role !== 'manager') throw new DomainError('FORBIDDEN', 403, ERROR_MESSAGES.CUBE_ACTION_BY_ENGINEER);
        const result28 = set.result28Mpa !== undefined ? set.result28Mpa : before.result28Mpa;
        if (cubeStatus({ grade: before.grade, result7Mpa: null, result28Mpa: result28 }) !== 'below_grade') {
          throw new DomainError('CUBE_ACTION_NOT_NEEDED', 409, ERROR_MESSAGES.CUBE_ACTION_NOT_NEEDED);
        }
        Object.assign(set, { actionNote: patch.actionNote, actionBy: req.user.id, actionAt: new Date() });
      }
      const [after] = await tx.update(cubes).set(set).where(eq(cubes.id, id)).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'concrete_cube_samples', entityId: id, before, after });
    });
    return getCube(app.db, id);
  });
}

/** A 28-day result not entered by day 30 after casting (IST), timed from the start of that day. */
registerEscalationSource('cube_test_due', {
  label: 'Cube test result due',
  async list(db, _rule, now) {
    const rows = await db
      .select({ id: cubes.id, element: cubes.element, grade: cubes.grade, castOn: cubes.castOn, projectId: cubes.projectId, projectCode: projects.code })
      .from(cubes)
      .innerJoin(projects, eq(projects.id, cubes.projectId))
      .where(and(isNull(cubes.result28Mpa), lte(cubes.castOn, plusDays(todayIst(now), -DUE_AFTER_DAYS))));
    return rows.map((c) => ({
      entityType: 'cube_sample',
      entityId: c.id,
      title: `Cube result due: ${c.projectCode} ${c.element} (${c.grade}), cast ${dateText(c.castOn)}, 28-day test was due ${dateText(cubeDueDates(c.castOn).due28)}`,
      link: `/quality/cubes?projectId=${c.projectId}`,
      projectId: c.projectId,
      since: startOfIstDay(plusDays(c.castOn, DUE_AFTER_DAYS)),
    }));
  },
});

/** A 28-day result below fck with no engineer's action recorded, timed from the test date. */
registerEscalationSource('cube_below_grade', {
  label: 'Cube result below grade',
  async list(db) {
    const rows = await db
      .select({ id: cubes.id, element: cubes.element, grade: cubes.grade, result28Mpa: cubes.result28Mpa, tested28On: cubes.tested28On, castOn: cubes.castOn, projectId: cubes.projectId, projectCode: projects.code, updatedAt: cubes.updatedAt })
      .from(cubes)
      .innerJoin(projects, eq(projects.id, cubes.projectId))
      .where(and(isNotNull(cubes.result28Mpa), isNull(cubes.actionNote), sql`${cubes.result28Mpa} < case ${cubes.grade} when 'M15' then 15 when 'M20' then 20 when 'M25' then 25 else 30 end`));
    return rows.map((c) => ({
      entityType: 'cube_sample',
      entityId: c.id,
      title: `Cube below grade: ${c.projectCode} ${c.element}, ${c.result28Mpa} N/mm² against ${c.grade} (${CUBE_FCK[c.grade]}). Engineer's action needed`,
      link: `/quality/cubes?projectId=${c.projectId}`,
      projectId: c.projectId,
      since: c.tested28On ? startOfIstDay(c.tested28On) : c.updatedAt,
    }));
  },
});
