import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, projectCessSchema, roundDiv, type ProjectCess, type ProjectCessInput } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { docNotFound } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { projectCess } from '../db/schema/contracts.js';
import { users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, type AuditInfo } from './common.js';

const idParams = z.object({ id: z.string().uuid() });
const DEFAULT_RATE_BPS = 100;

/** Posted expense (5xxx) debits less credits tagged to the project, in paise. */
export async function projectCostToDate(db: DbOrTx, projectId: string): Promise<number> {
  const [r] = await db
    .select({ v: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text` })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalLines.projectId, projectId), like(accounts.code, '5%')));
  return Number(r?.v ?? 0);
}

/**
 * Pass 9, 3.5 (research C3): the 1% construction cess of a project. With no row the status is
 * "CA to confirm" at 1%. The estimate is the rate on the cost to date, and none when exempt.
 * A status only: nothing is posted.
 */
export async function projectCessFor(db: DbOrTx, projectId: string): Promise<ProjectCess> {
  const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId));
  if (!project) throw docNotFound();
  const [row] = await db
    .select({ status: projectCess.status, reason: projectCess.reason, rateBps: projectCess.rateBps, updatedAt: projectCess.updatedAt, updatedByName: users.name })
    .from(projectCess)
    .leftJoin(users, eq(users.id, projectCess.updatedBy))
    .where(eq(projectCess.projectId, projectId));
  const status = row?.status ?? 'ca_to_confirm';
  const rateBps = row?.rateBps ?? DEFAULT_RATE_BPS;
  const costToDatePaise = await projectCostToDate(db, projectId);
  return {
    projectId,
    status,
    reason: row?.reason ?? null,
    rateBps,
    costToDatePaise,
    estimatePaise: status === 'exempt' ? null : roundDiv(BigInt(Math.max(0, costToDatePaise)) * BigInt(rateBps), 10_000n),
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
    updatedByName: row?.updatedByName ?? null,
  };
}

/** One active site's cess on the contracts summary. */
export type ProjectCessRow = ProjectCess & { projectCode: string; projectName: string };

/** The cess of every active project, in code order (contracts summary, Pass 9, 3.5). */
export async function cessByProject(db: DbOrTx): Promise<ProjectCessRow[]> {
  const active = await db
    .select({
      projectId: projects.id,
      projectCode: projects.code,
      projectName: projects.name,
      status: projectCess.status,
      reason: projectCess.reason,
      rateBps: projectCess.rateBps,
      updatedAt: projectCess.updatedAt,
      updatedByName: users.name,
    })
    .from(projects)
    .leftJoin(projectCess, eq(projectCess.projectId, projects.id))
    .leftJoin(users, eq(users.id, projectCess.updatedBy))
    .where(eq(projects.status, 'active'))
    .orderBy(projects.code);
  if (active.length === 0) return [];
  const costs = await db
    .select({ projectId: journalLines.projectId, v: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text` })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(inArray(journalLines.projectId, active.map((p) => p.projectId)), like(accounts.code, '5%')))
    .groupBy(journalLines.projectId);
  const costBy = new Map(costs.map((c) => [c.projectId, Number(c.v)]));
  return active.map((p) => {
    const status = p.status ?? 'ca_to_confirm';
    const rateBps = p.rateBps ?? DEFAULT_RATE_BPS;
    const costToDatePaise = costBy.get(p.projectId) ?? 0;
    return {
      projectId: p.projectId,
      projectCode: p.projectCode,
      projectName: p.projectName,
      status,
      reason: p.reason ?? null,
      rateBps,
      costToDatePaise,
      estimatePaise: status === 'exempt' ? null : roundDiv(BigInt(Math.max(0, costToDatePaise)) * BigInt(rateBps), 10_000n),
      updatedAt: p.updatedAt ? p.updatedAt.toISOString() : null,
      updatedByName: p.updatedByName ?? null,
    };
  });
}

/** The owner sets the status; exempt needs a reason (422 CESS_EXEMPT_REASON). Audited. */
export async function setProjectCess(tx: Tx, projectId: string, input: ProjectCessInput, actor: Actor, audit: AuditInfo = {}): Promise<ProjectCess> {
  const reason = input.reason?.trim() || null;
  if (input.status === 'exempt' && !reason) throw new DomainError('CESS_EXEMPT_REASON', 422, ERROR_MESSAGES.CESS_EXEMPT_REASON);
  const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId));
  if (!project) throw docNotFound();
  const [before] = await tx.select().from(projectCess).where(eq(projectCess.projectId, projectId)).for('update');
  const values = { status: input.status, reason, updatedBy: actor.id, updatedAt: new Date() };
  const [after] = before
    ? await tx.update(projectCess).set(values).where(eq(projectCess.projectId, projectId)).returning()
    : await tx.insert(projectCess).values({ projectId, ...values }).returning();
  await writeAudit(tx, { actor, ...audit, action: before ? 'update' : 'create', entity: 'project_cess', entityId: projectId, before: before ?? null, after: after! });
  return projectCessFor(tx, projectId);
}

/** The office reads it; only the owner changes it. Never supervisors. */
export async function cessRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:id/cess', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return projectCessFor(app.db, idParams.parse(req.params).id);
  });

  app.put('/api/projects/:id/cess', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = projectCessSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction((tx) => setProjectCess(tx, id, body, actor, audit));
  });
}
