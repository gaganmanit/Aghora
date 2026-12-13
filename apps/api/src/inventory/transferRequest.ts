import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { can, milliToQty, qtyToMilli, type StockTransferCreate } from '@aghora/shared';
import { projectIdsOf, type AuthUser } from '../auth/guard.js';
import type { Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { stockTransfers } from '../db/schema/inventory.js';
import { DomainError } from '../errors.js';
export const transferRequestMissing = () => new DomainError('TRANSFER_REQUEST_NOT_FOUND', 404, 'Transfer request not found');
export function assertTransferOperator(actor: AuthUser, expected?: string) {
  if (expected && expected.toLowerCase() !== actor.id.toLowerCase()) throw new DomainError('TRANSFER_OPERATOR_CHANGED', 409, 'Return to the original account before continuing this transfer.');
}
/** Immutable original instructions, independent of later draft edits or posting. */
export function transferRequestFields(input: StockTransferCreate, actorId: string) {
  if (!input.requestId) return { requestId: null, requestFingerprint: null };
  return { requestId: input.requestId.toLowerCase(), requestFingerprint: createHash('sha256').update(JSON.stringify({
    actorId: actorId.toLowerCase(), fromProjectId: input.fromProjectId.toLowerCase(), toProjectId: input.toProjectId.toLowerCase(), transferDate: input.transferDate,
    vehicleNo: input.vehicleNo?.trim().toUpperCase() || null, note: input.note?.trim() || null,
    lines: input.lines.map(line => ({ itemId: line.itemId.toLowerCase(), qty: milliToQty(qtyToMilli(line.qty)) })),
  })).digest('hex') };
}
/** Both creation and lookup wait for the same original actor/nonce before reading its result. */
export async function findTransferRequest(tx: Tx, actorId: string, requestId: string) {
  const key = actorId.toLowerCase() + ':' + requestId.toLowerCase();
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('transfer_create_request'), hashtext(${key}))`);
  const [saved] = await tx.select().from(stockTransfers).where(and(eq(stockTransfers.createdBy, actorId), eq(stockTransfers.requestId, requestId.toLowerCase()))).for('share');
  return saved ?? null;
}
/** Assignment changes use the same user lock; recheck after waiting on the document. */
export async function currentTransferOperator(tx: Tx, actor: AuthUser): Promise<AuthUser> {
  const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).for('share');
  if (!current?.active || current.role !== actor.role || !can(current.role, 'stock.transfer')) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to continue this transfer request');
  return { ...actor, projectIds: current.role === 'supervisor' ? await projectIdsOf(tx, actor.id) : actor.projectIds };
}
