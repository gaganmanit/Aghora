import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { milliToQty, qtyToMilli, type GrnCreate } from '@aghora/shared';
import { assertProjectAccess, type AuthUser } from '../auth/guard.js';
import type { Tx } from '../db/client.js';
import { grns, purchaseOrders } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';

/** One operator-generated request identifies a physical delivery, even after its draft changes. */
export function grnRequestFields(input: GrnCreate, actorId: string) {
  if (!input.requestId) return { requestId: null, requestFingerprint: null };
  const fingerprint = createHash('sha256').update(JSON.stringify({
    actorId: actorId.toLowerCase(),
    purchaseOrderId: input.purchaseOrderId.toLowerCase(),
    grnDate: input.grnDate,
    challanNo: input.challanNo ?? null,
    vehicleNo: input.vehicleNo ?? null,
    notes: input.notes ?? null,
    lines: input.lines.map(line => ({
      poLineId: line.poLineId.toLowerCase(),
      receivedQty: milliToQty(qtyToMilli(line.receivedQty)),
      rejectedQty: milliToQty(qtyToMilli(line.rejectedQty)),
      rejectReason: line.rejectReason ?? null,
    })),
  })).digest('hex');
  return { requestId: input.requestId.toLowerCase(), requestFingerprint: fingerprint };
}

/** Creation and lookup share this lock. Unrelated requests keep their order SHARE lock. */
export async function lockGrnRequest(tx: Tx, actorId: string, requestId: string) {
  const key = actorId.toLowerCase() + ':' + requestId.toLowerCase();
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('grn_request'), hashtext(${key}))`);
}

/** The caller must hold the request lock and still have access to the original project. */
export async function replayGrnRequest(tx: Tx, input: GrnCreate, user: AuthUser) {
  if (!input.requestId) return null;
  const fields = grnRequestFields(input, user.id);
  await lockGrnRequest(tx, user.id, input.requestId);
  const [existing] = await tx
    .select({ id: grns.id, projectId: grns.projectId, fingerprint: grns.requestFingerprint })
    .from(grns)
    .where(and(eq(grns.createdBy, user.id), eq(grns.requestId, fields.requestId!)));
  if (!existing) return null;
  assertProjectAccess(user, existing.projectId);
  if (existing.fingerprint !== fields.requestFingerprint) {
    throw new DomainError('GRN_REQUEST_CHANGED', 409, 'This delivery request was saved with different details. Check its saved copy before continuing.');
  }
  return existing.id;
}

/** A request lookup is always scoped to this operator and order, including a discarded delivery. */
export async function findGrnRequest(tx: Tx, requestId: string, purchaseOrderId: string, user: AuthUser) {
  await lockGrnRequest(tx, user.id, requestId);
  const [po] = await tx.select({ projectId: purchaseOrders.projectId }).from(purchaseOrders).where(eq(purchaseOrders.id, purchaseOrderId));
  if (!po) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown purchase order');
  assertProjectAccess(user, po.projectId);
  const [found] = await tx.select({ id: grns.id, projectId: grns.projectId }).from(grns).where(and(
    eq(grns.createdBy, user.id), eq(grns.requestId, requestId), eq(grns.purchaseOrderId, purchaseOrderId),
  ));
  if (!found) return null;
  assertProjectAccess(user, found.projectId);
  return found.id;
}
