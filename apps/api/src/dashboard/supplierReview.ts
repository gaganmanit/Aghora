import { openBills } from '../analytics/outstanding.js';
import type { DbOrTx } from '../db/client.js';

/** Read-only FIFO estimates from today's supplier control balances, not invoice payment allocations. */
export async function supplierReview(db: DbOrTx, asOf: string) {
  return { asOf, bills: await openBills(db, undefined, { asOf, vendorsOnly: true }) };
}
