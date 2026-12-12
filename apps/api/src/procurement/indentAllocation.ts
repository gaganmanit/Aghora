import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { qtyOut } from './common.js';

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
  return new Map(rows.map(row => [row.lineId!, qtyOut(row.qty)!]));
}
