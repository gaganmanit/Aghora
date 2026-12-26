import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, ne, notInArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { CONTRACTOR_RECOVERIES_ACCOUNT, formatINR, RECOVERY_STATUSES, recoveryRecoverSchema, recoveryWaiveSchema, type RecoverySource } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { raBillDeductions, raBills } from '../db/schema/contracts.js';
import { contractorRecoveries } from '../db/schema/inventory.js';
import { parties, projects } from '../db/schema/masters.js';
import { vouchers, voucherLines } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { registerVoucherGuard } from '../vouchers/service.js';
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

// --- RA bill deductions (stream A's RA bills deduct these) --------------------------------------
//
// Accounting, decided at the merge: the wastage (or write-off) approval already charged the
// project (Dr 5610 / 5640, Cr stock or the asset) and posts nothing for the contractor. The RA
// bill's deduction is the only entry for the recovery: Cr 5310 Recoveries from Contractors
// (tagged with the recovery's project) against a smaller contractor payable. Marking a recovery
// recovered posts nothing, so nothing is counted twice; cancelling the RA bill reverses its
// entry and opens the recovery again.

/** Live (not cancelled, not yet posted) RA bills that hold each of these recoveries as a deduction line. */
export async function recoveriesOnLiveBills(db: DbOrTx, recoveryIds: string[], exceptBillId?: string) {
  if (recoveryIds.length === 0) return [];
  return db
    .select({ recoveryId: raBillDeductions.recoveryId, raBillId: raBills.id, raSeq: raBills.raSeq, status: raBills.status })
    .from(raBillDeductions)
    .innerJoin(raBills, eq(raBills.id, raBillDeductions.raBillId))
    .where(
      and(
        inArray(raBillDeductions.recoveryId, recoveryIds),
        notInArray(raBills.status, ['cancelled', 'posted']),
        exceptBillId ? ne(raBills.id, exceptBillId) : undefined,
      ),
    );
}

/** The recoveries an RA bill's deduction lines point at, by id. */
export async function recoveriesByIds(db: DbOrTx, ids: string[]) {
  if (ids.length === 0) return new Map<string, typeof contractorRecoveries.$inferSelect>();
  const rows = await db.select().from(contractorRecoveries).where(inArray(contractorRecoveries.id, ids));
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * Marks the recoveries an RA bill deducts as recovered, in the bill's posting transaction:
 * each must still be open (RECOVERY_NOT_OPEN otherwise, and the approval fails).
 */
export async function settleRaBillRecoveries(tx: Tx, bill: { id: string; docNo: string; billDate: string; recoveryIds: string[] }, actor: { id: string; role: string }) {
  if (bill.recoveryIds.length === 0) return;
  const rows = await tx.select().from(contractorRecoveries).where(inArray(contractorRecoveries.id, bill.recoveryIds)).orderBy(asc(contractorRecoveries.id)).for('update');
  for (const r of rows) {
    if (r.status !== 'open') throw new DomainError('RECOVERY_NOT_OPEN', 409, `${r.sourceNo} is already ${r.status}; take it off the bill`);
    const set = { status: 'recovered' as const, raBillRef: bill.docNo, raBillId: bill.id, recoveredOn: bill.billDate, settledBy: actor.id, settledAt: new Date() };
    await tx.update(contractorRecoveries).set(set).where(eq(contractorRecoveries.id, r.id));
    await writeAudit(tx, { actor, action: 'recover', entity: 'contractor_recoveries', entityId: r.id, before: { status: r.status }, after: set });
  }
}

/**
 * The voucher a recovery is settled by outside an RA bill: posted, a receipt or a journal, with a
 * credit to 5310 Recoveries from Contractors on the recovery's site that still covers it after
 * the other recoveries settled by the same voucher. If the voucher names parties, the contractor
 * must be one of them.
 */
async function assertVoucherCredit(tx: Tx, v: typeof vouchers.$inferSelect, r: typeof contractorRecoveries.$inferSelect) {
  // The caller locks voucher then recovery. The credit budget and posted status stay
  // stable until settlement commits, in the same lock order used by voucher cancellation.
  const voucherNo = v.docNo!;
  if (v.status !== 'posted') throw new DomainError('VOUCHER_NOT_POSTED', 422, `${voucherNo} is not posted`);
  if (v.type !== 'receipt' && v.type !== 'journal') throw new DomainError('WRONG_VOUCHER', 422, 'Settle a recovery with the receipt or journal voucher that credits 5310 Recoveries from Contractors');
  const lines = await tx.select().from(voucherLines).where(eq(voucherLines.voucherId, v.id));
  const parties = new Set(lines.map((l) => l.partyId).filter((p): p is string => !!p));
  if (parties.size > 0 && !parties.has(r.contractorId)) throw new DomainError('WRONG_PARTY', 422, `${voucherNo} is not with this contractor`);
  const recoveries = await systemAccount(tx, CONTRACTOR_RECOVERIES_ACCOUNT);
  // Use the project recorded in the journal. A line can override the header.
  const credited = lines
    .filter((l) => l.accountId === recoveries.id && (l.projectId ?? v.projectId) === r.projectId)
    .reduce((s, l) => s + l.creditPaise - l.debitPaise, 0);
  const [used] = await tx
    .select({ total: sql<string>`coalesce(sum(${contractorRecoveries.amountPaise}), 0)::text` })
    .from(contractorRecoveries)
    .where(and(eq(contractorRecoveries.voucherId, v.id), eq(contractorRecoveries.projectId, r.projectId), eq(contractorRecoveries.status, 'recovered')));
  const left = credited - Number(used?.total ?? 0);
  if (left < r.amountPaise) {
    throw new DomainError('VOUCHER_SHORT', 422, `${voucherNo} credits ${formatINR(Math.max(left, 0))} to 5310 Recoveries from Contractors for this site that is not yet matched; ${formatINR(r.amountPaise)} is needed`);
  }
}

/** Cancelling a voucher that settled recoveries reverses its 5310 credit: they are open again. */
registerVoucherGuard({
  async beforeCancel(tx, doc, _lines, actor) {
    const rows = await tx.select().from(contractorRecoveries).where(and(eq(contractorRecoveries.voucherId, doc.id), eq(contractorRecoveries.status, 'recovered'))).orderBy(asc(contractorRecoveries.id)).for('update');
    for (const r of rows) {
      const set = { status: 'open' as const, raBillRef: null, voucherId: null, recoveredOn: null, settledBy: null, settledAt: null };
      await tx.update(contractorRecoveries).set(set).where(eq(contractorRecoveries.id, r.id));
      await writeAudit(tx, { actor, action: 'reopen', entity: 'contractor_recoveries', entityId: r.id, before: { status: r.status, raBillRef: r.raBillRef }, after: set });
    }
  },
});

/** A posted RA bill was cancelled (its entry reversed): what it recovered is open again. */
export async function reopenRaBillRecoveries(tx: Tx, raBillId: string, actor: { id: string; role: string }) {
  const rows = await tx
    .select()
    .from(contractorRecoveries)
    .where(and(eq(contractorRecoveries.raBillId, raBillId), eq(contractorRecoveries.status, 'recovered')))
    .orderBy(asc(contractorRecoveries.id))
    .for('update');
  for (const r of rows) {
    const set = { status: 'open' as const, raBillRef: null, raBillId: null, recoveredOn: null, settledBy: null, settledAt: null };
    await tx.update(contractorRecoveries).set(set).where(eq(contractorRecoveries.id, r.id));
    await writeAudit(tx, { actor, action: 'reopen', entity: 'contractor_recoveries', entityId: r.id, before: { status: r.status, raBillRef: r.raBillRef }, after: set });
  }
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
 *  - POST /api/wastage/recoveries/:id/recover { voucherNo } closes an open recovery against
 *    a posted receipt or journal. Owners and accountants receive 409 if it is already closed.
 *  - POST /api/wastage/recoveries/:id/waive { reason } (owner) lets the contractor off.
 *  - GET /api/wastage/recoveries?status=&contractorId=&projectId= lists all, for the office.
 */
export async function recoveryRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.get('/api/wastage/recoveries', { preHandler: office }, async (req) => listRecoveries(app.db, listQuery.parse(req.query)));

  /**
   * Contract for RA bills (stream A). GET /api/wastage/recoverable?contractorId=<uuid>[&projectId=<uuid>]
   * (owner/manager/accountant) → { contractorId, totalPaise, recoveries: [{ id, contractorId, contractorName,
   * projectId, projectCode, sourceType, sourceId, sourceNo, description, amountPaise, status: 'open', createdAt,
   * heldBy: { raBillId, raSeq, status } | null }] }, oldest first (heldBy: a draft or pending RA bill already
   * deducts it). The RA bill form offers these as deduction lines (recoveryId on the line); posting the
   * bill marks them recovered in the same transaction (settleRaBillRecoveries) and cancelling it opens
   * them again. POST /api/wastage/recoveries/:id/recover { voucherNo } uses existing posted credit
   * for an external settlement. No new journal is posted here. The owner can waive an
   * open recovery with { reason }.
   */
  app.get('/api/wastage/recoverable', { preHandler: office }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = recoverableQuery.parse(req.query);
    return app.db.transaction(async tx => {
      const rows = (await listRecoveries(tx, { ...q, status: 'open' })).reverse();
      const held = new Map((await recoveriesOnLiveBills(tx, rows.map((r) => r.id))).map((h) => [h.recoveryId!, { raBillId: h.raBillId, raSeq: h.raSeq, status: h.status }]));
      return {
        contractorId: q.contractorId,
        totalPaise: rows.reduce((s, r) => s + r.amountPaise, 0),
        recoveries: rows.map((r) => ({ ...r, heldBy: held.get(r.id) ?? null })),
      };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.post('/api/wastage/recoveries/:id/recover', { preHandler: [app.authenticate, requirePermission('recoveries.settle')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = recoveryRecoverSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      // Preserve missing/closed recovery errors before looking up its settlement voucher.
      // Recheck the row after locking; this first read does not authorize any mutation.
      const [reference] = await tx.select({ status: contractorRecoveries.status }).from(contractorRecoveries).where(eq(contractorRecoveries.id, id));
      if (!reference) throw new DomainError('NOT_FOUND', 404, 'Recovery not found');
      if (reference.status !== 'open') throw new DomainError('RECOVERY_NOT_OPEN', 409, `This recovery is already ${reference.status}`);
      const voucherNo = body.voucherNo.trim().toUpperCase();
      const [v] = await tx.select().from(vouchers).where(eq(vouchers.docNo, voucherNo)).for('update');
      if (!v) throw new DomainError('UNKNOWN_VOUCHER', 422, `No voucher ${voucherNo}`);
      const [r] = await tx.select().from(contractorRecoveries).where(eq(contractorRecoveries.id, id)).for('update');
      if (!r) throw new DomainError('NOT_FOUND', 404, 'Recovery not found');
      if (r.status !== 'open') throw new DomainError('RECOVERY_NOT_OPEN', 409, `This recovery is already ${r.status}`);
      await assertVoucherCredit(tx, v, r);
      const [after] = await tx
        .update(contractorRecoveries)
        .set({ status: 'recovered', raBillRef: v.docNo, raBillId: null, voucherId: v.id, recoveredOn: v.date, settledBy: req.user.id, settledAt: new Date() })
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
