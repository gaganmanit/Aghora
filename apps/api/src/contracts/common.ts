import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';

export { actorAndAudit, forbidden, qtyOut, sumQty, type AuditInfo } from '../procurement/common.js';

/** A contractor party; 422 UNKNOWN_REFERENCE, or BAD_PARTY if not an active contractor. */
export async function loadContractor(db: DbOrTx, id: string, opts: { allowInactive?: boolean } = {}) {
  const [p] = await db.select().from(parties).where(eq(parties.id, id));
  if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown contractor');
  if (p.type !== 'contractor') throw new DomainError('BAD_PARTY', 422, `${p.name} is not a contractor`);
  if (!p.active && !opts.allowInactive) throw new DomainError('BAD_PARTY', 422, `${p.name} is inactive`);
  return p;
}

/**
 * Ledger balance (debit − credit, paise) of the system account `code` (its system key) per party, over all journal
 * lines (reversals included, so cancelled documents net out).
 */
export async function partyBalances(db: DbOrTx, code: string, partyIds: string[]): Promise<Map<string, number>> {
  if (partyIds.length === 0) return new Map();
  const rows = await db
    .select({ partyId: journalLines.partyId, bal: sql<string>`sum(${journalLines.debitPaise} - ${journalLines.creditPaise})::text` })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.systemKey, code), inArray(journalLines.partyId, partyIds)))
    .groupBy(journalLines.partyId);
  return new Map(rows.map((r) => [r.partyId!, Number(r.bal)]));
}

/** One party's balance of an account (debit − credit). */
export async function partyBalance(db: DbOrTx, code: string, partyId: string): Promise<number> {
  return (await partyBalances(db, code, [partyId])).get(partyId) ?? 0;
}

/** Keys removed from a record (money-free views for supervisors). */
export function omit<T extends object>(obj: T, keys: readonly string[]): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k))) as Partial<T>;
}

/** Today's date in India minus nothing: a document may not be dated after it. */
export function assertNotFuture(date: string, today: string, what: string): void {
  if (date > today) throw new DomainError('FUTURE_DATE', 422, `${what} cannot be dated in the future`);
}
