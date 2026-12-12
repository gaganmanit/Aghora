import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { RECOVERY_STATUSES, recoveryRecoverSchema, recoveryWaiveSchema, type RecoverySource } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { contractorRecoveries } from '../db/schema/inventory.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { idParams } from './common.js';

const listQuery = z.object({
  contractorId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  status: z.enum(RECOVERY_STATUSES).optional(),
});
const recoverableQuery = z.object({ contractorId: z.string().uuid(), projectId: z.string().uuid().optional() });

/** Opens a recovery against a contractor for an approved wastage or asset write-off. */
export async function openRecovery(
  tx: Tx,
  r: { contractorId: string; projectId: string; sourceType: RecoverySource; sourceId: string; sourceNo: string; description: string; amountPaise: number },
) {
  if (r.amountPaise <= 0) return null;
  const [row] = await tx.insert(contractorRecoveries).values(r).returning();
  return row!;
}

/**
 * When the wastage or write-off behind a recovery is cancelled: an open recovery is waived
 * with the reason; one already deducted in an RA bill blocks the cancel (RECOVERY_SETTLED).
 */
export async function voidRecovery(tx: Tx, sourceType: RecoverySource, sourceId: string, reason: string, actor: { id: string; role: string }) {
  const [r] = await tx
    .select()
    .from(contractorRecoveries)
    .where(and(eq(contractorRecoveries.sourceType, sourceType), eq(contractorRecoveries.sourceId, sourceId)))
    .for('update');
  if (!r || r.status === 'waived') return;
  if (r.status === 'recovered') {
    throw new DomainError('RECOVERY_SETTLED', 409, `${r.sourceNo} was already deducted from the contractor in ${r.raBillRef}; refund it there first`);
  }
  const now = new Date();
  await tx.update(contractorRecoveries).set({ status: 'waived', waiveReason: reason, settledBy: actor.id, settledAt: now }).where(eq(contractorRecoveries.id, r.id));
  await writeAudit(tx, { actor, action: 'waive', entity: 'contractor_recoveries', entityId: r.id, before: { status: r.status }, after: { status: 'waived', waiveReason: reason } });
}

export async function listRecoveries(db: DbOrTx, f: { contractorId?: string; projectId?: string; status?: (typeof RECOVERY_STATUSES)[number] }) {
  const conds: Array<SQL | undefined> = [
    f.contractorId ? eq(contractorRecoveries.contractorId, f.contractorId) : undefined,
    f.projectId ? eq(contractorRecoveries.projectId, f.projectId) : undefined,
    f.status ? eq(contractorRecoveries.status, f.status) : undefined,
  ];
  return db
    .select({
      id: contractorRecoveries.id,
      contractorId: contractorRecoveries.contractorId,
      contractorName: parties.name,
      projectId: contractorRecoveries.projectId,
      projectCode: projects.code,
      sourceType: contractorRecoveries.sourceType,
      sourceId: contractorRecoveries.sourceId,
      sourceNo: contractorRecoveries.sourceNo,
      description: contractorRecoveries.description,
      amountPaise: contractorRecoveries.amountPaise,
      status: contractorRecoveries.status,
      raBillRef: contractorRecoveries.raBillRef,
      raBillId: contractorRecoveries.raBillId,
      recoveredOn: contractorRecoveries.recoveredOn,
      waiveReason: contractorRecoveries.waiveReason,
      settledByName: users.name,
      settledAt: contractorRecoveries.settledAt,
      createdAt: contractorRecoveries.createdAt,
    })
    .from(contractorRecoveries)
    .innerJoin(parties, eq(parties.id, contractorRecoveries.contractorId))
    .innerJoin(projects, eq(projects.id, contractorRecoveries.projectId))
    .leftJoin(users, eq(users.id, contractorRecoveries.settledBy))
    .where(and(...conds))
    .orderBy(desc(contractorRecoveries.createdAt));
}

/**
 * Contractor recoveries (the contract with RA billing):
 *  - GET /api/wastage/recoverable?contractorId=&projectId= → { contractorId, totalPaise, recoveries[] }:
 *    the open recoveries an RA bill should deduct (wastage and lost tools), oldest first.
 *  - POST /api/wastage/recoveries/:id/recover { raBillRef, raBillId?, recoveredOn } marks one
 *    deducted (recoveries.settle: owner, accountant); 409 RECOVERY_NOT_OPEN if it is not open.
 *  - POST /api/wastage/recoveries/:id/waive { reason } (owner) lets the contractor off.
 *  - GET /api/wastage/recoveries?status=&contractorId=&projectId= lists all, for the office.
 */
export async function recoveryRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.get('/api/wastage/recoveries', { preHandler: office }, async (req) => listRecoveries(app.db, listQuery.parse(req.query)));

  /**
   * Contract for RA bills (stream A). GET /api/wastage/recoverable?contractorId=<uuid>[&projectId=<uuid>]
   * (owner/manager/accountant) → { contractorId, totalPaise, recoveries: [{ id, contractorId, contractorName,
   * projectId, projectCode, sourceType, sourceId, sourceNo, description, amountPaise, status: 'open', createdAt }] },
   * oldest first. The RA bill deducts what it chooses, then, once the bill is approved, calls
   * POST /api/wastage/recoveries/:id/recover { raBillRef, raBillId?, recoveredOn } (owner or accountant,
   * permission recoveries.settle) for each one. A recovery already settled or waived answers 409 RECOVERY_NOT_OPEN; nothing is posted
   * here, the deduction is the RA bill's own entry. The owner can waive one with { reason } instead.
   */
  app.get('/api/wastage/recoverable', { preHandler: office }, async (req) => {
    const q = recoverableQuery.parse(req.query);
    const rows = (await listRecoveries(app.db, { ...q, status: 'open' })).reverse();
    return { contractorId: q.contractorId, totalPaise: rows.reduce((s, r) => s + r.amountPaise, 0), recoveries: rows };
  });

  app.post('/api/wastage/recoveries/:id/recover', { preHandler: [app.authenticate, requirePermission('recoveries.settle')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = recoveryRecoverSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      const [r] = await tx.select().from(contractorRecoveries).where(eq(contractorRecoveries.id, id)).for('update');
      if (!r) throw new DomainError('NOT_FOUND', 404, 'Recovery not found');
      if (r.status !== 'open') throw new DomainError('RECOVERY_NOT_OPEN', 409, `This recovery is already ${r.status}`);
      const [after] = await tx
        .update(contractorRecoveries)
        .set({ status: 'recovered', raBillRef: body.raBillRef, raBillId: body.raBillId ?? null, recoveredOn: body.recoveredOn, settledBy: req.user.id, settledAt: new Date() })
        .where(eq(contractorRecoveries.id, id))
        .returning();
      await writeAudit(tx, { ...auditContext(req), action: 'recover', entity: 'contractor_recoveries', entityId: id, before: { status: r.status }, after });
      return after;
    });
  });

  app.post('/api/wastage/recoveries/:id/waive', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = recoveryWaiveSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      const [r] = await tx.select().from(contractorRecoveries).where(eq(contractorRecoveries.id, id)).for('update');
      if (!r) throw new DomainError('NOT_FOUND', 404, 'Recovery not found');
      if (r.status !== 'open') throw new DomainError('RECOVERY_NOT_OPEN', 409, `This recovery is already ${r.status}`);
      const [after] = await tx
        .update(contractorRecoveries)
        .set({ status: 'waived', waiveReason: body.reason, settledBy: req.user.id, settledAt: new Date() })
        .where(eq(contractorRecoveries.id, id))
        .returning();
      await writeAudit(tx, { ...auditContext(req), action: 'waive', entity: 'contractor_recoveries', entityId: id, before: { status: r.status }, after });
      return after;
    });
  });
}

/** Open recovery totals per contractor (for summaries). */
export async function openRecoveryTotal(db: DbOrTx, projectIds?: string[]) {
  if (projectIds?.length === 0) return { count: 0, totalPaise: 0 };
  const [row] = await db
    .select({ count: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(${contractorRecoveries.amountPaise}), 0)::text` })
    .from(contractorRecoveries)
    .where(and(eq(contractorRecoveries.status, 'open'), projectIds ? inArray(contractorRecoveries.projectId, projectIds) : undefined));
  return { count: row?.count ?? 0, totalPaise: Number(row?.total ?? 0) };
}
