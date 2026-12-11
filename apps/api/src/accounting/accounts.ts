import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { accounts, type Account } from '../db/schema/accounting.js';

/** Account by its chart code (e.g. '1110'); throws if no such account. */
export async function accountByCode(db: DbOrTx, code: string): Promise<Account> {
  const [row] = await db.select().from(accounts).where(eq(accounts.code, code));
  if (!row) throw new Error(`Account not found: ${code}`);
  return row;
}
