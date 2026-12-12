import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { indentLines, indents, purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { aggregateQtyToMilli, milliToQty } from '@aghora/shared';
import { DomainError } from '../errors.js';

/** Quantity still allocated to an indent. A short-close releases only what never arrived. */
export const indentAllocationQuantity = sql<string>`case
  when ${purchaseOrders.status} = 'cancelled' then 0
  when ${purchaseOrders.receiptStatus} = 'short_closed' then ${purchaseOrderLines.receivedQty}
  else ${purchaseOrderLines.qty}
end`;

/** Drafts reserve their full quantity. Closed orders retain their accepted receipts. */
export async function orderedByIndentLine(db: DbOrTx, lineIds: string[]): Promise<Map<string, string>> {
  if (lineIds.length === 0) return new Map();
  const rows = await db
    .select({ lineId: purchaseOrderLines.indentLineId, qty: sql<string>`sum(${indentAllocationQuantity})::text` })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .where(and(inArray(purchaseOrderLines.indentLineId, lineIds), ne(purchaseOrders.status, 'cancelled')))
    .groupBy(purchaseOrderLines.indentLineId);
  return new Map(rows.map(row => [row.lineId!, milliToQty(aggregateQtyToMilli(row.qty))]));
}

/** Every allocation writer takes linked parent indents in the same order before order rows. */
export async function lockIndentParents(db: DbOrTx, lineIds: string[]): Promise<Set<string>> {
  if (!lineIds.length) return new Set();
  const references = await db.select({ indentId: indentLines.indentId }).from(indentLines).where(inArray(indentLines.id, [...new Set(lineIds)]));
  const ids = [...new Set(references.map(row => row.indentId))];
  if (!ids.length) return new Set();
  const locked = await db.select({ id: indents.id }).from(indents).where(inArray(indents.id, ids)).orderBy(asc(indents.id)).for('no key update');
  return new Set(locked.map(row => row.id));
}

export const changedIndentAllocation = () => new DomainError('INDENT_ALLOCATION_CHANGED', 409,
  'Another order or delivery changed the quantity allocated to this indent. Refresh the indent, review the remaining quantity and save again.');

/** Call only within a transaction. Include old and proposed links before locking the order. */
export async function lockPurchaseOrderAllocation(db: DbOrTx, id: string, newLineIds: string[] = []) {
  const previous = await db.select({ lineId: purchaseOrderLines.indentLineId }).from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, id));
  const lockedParents = await lockIndentParents(db, [...newLineIds, ...previous.flatMap(row => row.lineId ? [row.lineId] : [])]);
  const [order] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).for('update');
  if (!order) return undefined;
  // A concurrent edit may have moved the order to another indent before the locks were acquired.
  // Refuse that stale attempt without taking another parent lock after the order lock.
  const current = await db.select({ indentId: indentLines.indentId }).from(purchaseOrderLines)
    .innerJoin(indentLines, eq(indentLines.id, purchaseOrderLines.indentLineId)).where(eq(purchaseOrderLines.poId, id));
  if (current.some(row => !lockedParents.has(row.indentId))) throw changedIndentAllocation();
  return order;
}
