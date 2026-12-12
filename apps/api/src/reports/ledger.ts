import { and, asc, eq, gte, lt, lte, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { DomainError } from '../errors.js';

export interface LedgerRow {
  date: string;
  entryNo: string;
  narration: string;
  debitPaise: number;
  creditPaise: number;
  /** Running balance, debit positive. */
  balancePaise: number;
}

export interface LedgerReport {
  accountId: string;
  accountCode: string;
  accountName: string;
  from: string;
  to: string;
  /** Net (debit - credit) of everything dated before `from`. */
  openingPaise: number;
  rows: LedgerRow[];
  closingPaise: number;
}

/**
 * One account's ledger for [from, to], optionally narrowed to a party and/or project
 * (the opening balance is narrowed the same way). 404 ACCOUNT_NOT_FOUND. A cash/bank
 * book is the ledger of a cash/bank account.
 */
export async function ledger(
  db: DbOrTx,
  q: { accountId: string; partyId?: string; projectId?: string; from: string; to: string },
): Promise<LedgerReport> {
  const [account] = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.id, q.accountId));
  if (!account) throw new DomainError('ACCOUNT_NOT_FOUND', 404, 'Account not found');

  const filters: SQL[] = [eq(journalLines.accountId, q.accountId)];
  if (q.partyId) filters.push(eq(journalLines.partyId, q.partyId));
  if (q.projectId) filters.push(eq(journalLines.projectId, q.projectId));

  const [opening] = await db
    .select({
      net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(...filters, lt(journalEntries.date, q.from)));
  const openingPaise = opening?.net ?? 0;

  // Entry numbers belong to different series. Sorting PV, REV and WS alphabetically
  // can put both payment and reversal before the wage posting in the running balance.
  // PostgreSQL now() records transaction start, so a reversing transaction might have
  // an earlier timestamp than the entry it later read. Keep the source first on a tie.
  const original = alias(journalEntries, 'original_entry');
  const lines = await db
    .select({
      date: journalEntries.date,
      entryNo: journalEntries.entryNo,
      narration: journalEntries.narration,
      debitPaise: journalLines.debitPaise,
      creditPaise: journalLines.creditPaise,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(original, eq(journalEntries.reversalOf, original.id))
    .where(and(...filters, gte(journalEntries.date, q.from), lte(journalEntries.date, q.to)))
    .orderBy(
      asc(journalEntries.date),
      asc(sql`greatest(${journalEntries.createdAt}, ${original.createdAt})`),
      asc(sql`${journalEntries.reversalOf} is not null`),
      asc(journalEntries.entryNo),
      asc(journalLines.id),
    );

  let balance = openingPaise;
  const rows = lines.map((l) => {
    balance += l.debitPaise - l.creditPaise;
    return { ...l, balancePaise: balance };
  });
  return {
    accountId: account.id,
    accountCode: account.code,
    accountName: account.name,
    from: q.from,
    to: q.to,
    openingPaise,
    rows,
    closingPaise: balance,
  };
}
