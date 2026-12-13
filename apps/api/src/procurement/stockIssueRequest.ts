import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { milliToQty, qtyToMilli, type StockIssue } from '@aghora/shared';
import { assertProjectAccess, type AuthUser } from '../auth/guard.js';
import type { Tx } from '../db/client.js';
import { stockMovements } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';

export function assertStockIssueOperator(user: AuthUser, expectedOperatorId?: string) {
  if (expectedOperatorId && expectedOperatorId.toLowerCase() !== user.id.toLowerCase()) {
    throw new DomainError('STOCK_ISSUE_OPERATOR_CHANGED', 409, 'The signed-in user changed. Reopen the stock issue before continuing.');
  }
}

/** Request identity is scoped to the operator, independently of the stock-item lock. */
export function stockIssueRequestFields(input: StockIssue, actorId: string) {
  if (!input.requestId) return { requestId: null, requestFingerprint: null };
  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    actorId: actorId.toLowerCase(), projectId: input.projectId.toLowerCase(), itemId: input.itemId.toLowerCase(),
    date: input.date, qty: milliToQty(qtyToMilli(input.qty)), note: input.note?.trim() ?? null,
  })).digest('hex');
  return { requestId: input.requestId.toLowerCase(), requestFingerprint };
}

export async function lockStockIssueRequest(tx: Tx, actorId: string, requestId: string) {
  const key = actorId.toLowerCase() + ':' + requestId.toLowerCase();
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('stock_issue_request'), hashtext(${key}))`);
}

/** Acquire the request lock before the item lock and before checking depleted inventory. */
export async function replayStockIssueRequest(tx: Tx, input: StockIssue, user: AuthUser) {
  if (!input.requestId) return null;
  const fields = stockIssueRequestFields(input, user.id);
  await lockStockIssueRequest(tx, user.id, input.requestId);
  const [existing] = await tx.select().from(stockMovements).where(and(
    eq(stockMovements.createdBy, user.id), eq(stockMovements.requestId, fields.requestId!),
  ));
  if (!existing) return null;
  assertProjectAccess(user, existing.projectId);
  if (existing.requestFingerprint !== fields.requestFingerprint) {
    throw new DomainError('STOCK_ISSUE_CHANGED', 409, 'This stock issue request was saved with different details. Check the saved movement before continuing.');
  }
  return existing;
}

/** Lookup shares the creation lock, and checks project authority even for an absent key. */
export async function findStockIssueRequest(tx: Tx, requestId: string, projectId: string, user: AuthUser) {
  assertProjectAccess(user, projectId);
  await lockStockIssueRequest(tx, user.id, requestId);
  const [movement] = await tx.select().from(stockMovements).where(and(
    eq(stockMovements.createdBy, user.id), eq(stockMovements.requestId, requestId.toLowerCase()),
    eq(stockMovements.projectId, projectId), eq(stockMovements.type, 'ISSUE'), eq(stockMovements.sourceType, 'issue'),
  ));
  if (!movement) throw new DomainError('STOCK_ISSUE_NOT_FOUND', 404, 'No stock issue was found for this request.');
  return movement;
}
