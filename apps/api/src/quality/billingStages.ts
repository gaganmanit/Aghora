import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { normalizeMilestone, qaBillingStagesSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { qaBillingStages, qaInspections } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';

/**
 * Stages of a project that need a passed inspection before they are marked done or billed
 * (Pass 7, 1.3). Off by default: a project with no rows behaves as before.
 */

async function stagesOf(db: DbOrTx, projectId: string) {
  const rows = await db
    .select({ key: qaBillingStages.milestoneKey, name: qaBillingStages.milestoneName })
    .from(qaBillingStages)
    .where(eq(qaBillingStages.projectId, projectId))
    .orderBy(asc(qaBillingStages.milestoneKey));
  return rows;
}

/**
 * The names of the required stages among `keys` that have no signed-off passing inspection
 * in `scope` (the inspections that concern the work order, as the failed-inspection gate uses).
 */
export async function requiredStagesWithoutPass(db: DbOrTx, projectId: string, keys: readonly string[], scope: SQL): Promise<string[]> {
  if (keys.length === 0) return [];
  const required = await db
    .select({ key: qaBillingStages.milestoneKey, name: qaBillingStages.milestoneName })
    .from(qaBillingStages)
    .where(and(eq(qaBillingStages.projectId, projectId), inArray(qaBillingStages.milestoneKey, [...keys])));
  if (required.length === 0) return [];
  const passed = await db
    .selectDistinct({ key: qaInspections.milestoneKey })
    .from(qaInspections)
    .where(
      and(
        eq(qaInspections.projectId, projectId),
        eq(qaInspections.status, 'posted'),
        eq(qaInspections.result, 'pass'),
        inArray(qaInspections.milestoneKey, required.map((r) => r.key)),
        scope,
      ),
    );
  const done = new Set(passed.map((p) => p.key));
  return required
    .filter((r) => !done.has(r.key))
    .sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key))
    .map((r) => r.name);
}

const params = z.object({ id: z.string().uuid() });

export async function billingStageRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requireRole('owner', 'manager', 'accountant', 'supervisor')];
  const editors = [app.authenticate, requireRole('owner', 'manager')];

  const project = async (db: DbOrTx, id: string) => {
    const [row] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!row) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
  };

  app.get('/api/projects/:id/quality-billing-stages', { preHandler: readers }, async (req) => {
    const { id } = params.parse(req.params);
    assertProjectAccess(req.user, id);
    await project(app.db, id);
    return { stages: await stagesOf(app.db, id) };
  });

  /** Replaces the list. Names that match after `normalizeMilestone` are kept once, first spelling wins. */
  app.put('/api/projects/:id/quality-billing-stages', { preHandler: editors }, async (req) => {
    const { id } = params.parse(req.params);
    const { names } = qaBillingStagesSchema.parse(req.body);
    const wanted = new Map<string, string>();
    for (const name of names) {
      const key = normalizeMilestone(name);
      if (!wanted.has(key)) wanted.set(key, name.trim());
    }
    return app.db.transaction(async (tx) => {
      await project(tx, id);
      const before = await stagesOf(tx, id);
      const kept = new Set(before.map((s) => s.key));
      const removed = before.filter((s) => !wanted.has(s.key)).map((s) => s.key);
      if (removed.length) {
        await tx.delete(qaBillingStages).where(and(eq(qaBillingStages.projectId, id), inArray(qaBillingStages.milestoneKey, removed)));
      }
      const added = [...wanted].filter(([key]) => !kept.has(key));
      if (added.length) {
        await tx.insert(qaBillingStages).values(added.map(([key, name]) => ({ projectId: id, milestoneKey: key, milestoneName: name, requiredBy: req.user.id })));
      }
      const after = await stagesOf(tx, id);
      if (removed.length || added.length) {
        await writeAudit(tx, {
          ...auditContext(req),
          action: 'update',
          entity: 'qa_billing_stages',
          entityId: id,
          before: { names: before.map((s) => s.name) },
          after: { names: after.map((s) => s.name) },
        });
      }
      return { stages: after };
    });
  });
}
