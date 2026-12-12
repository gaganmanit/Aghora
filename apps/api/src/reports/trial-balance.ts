import { and, asc, eq, gte, lt, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';

export interface TrialBalanceRow {
  code: string;
  name: string;
  debitPaise: number;
  creditPaise: number;
}

export interface TrialBalanceReport {
  from: string;
  to: string;
  rows: TrialBalanceRow[];
  totals: { debitPaise: number; creditPaise: number };
}

/**
 * Closing balance as at `to` of every ledger (non-group) account that has an opening
 * balance (entries before `from`) or any movement in [from, to], shown net in the debit
 * or the credit column. Accounts with neither are omitted. Debit and credit totals are
 * equal because every entry balances.
 */
export async function trialBalance(db: DbOrTx, from: string, to: string): Promise<TrialBalanceReport> {
  const sum = (expr: ReturnType<typeof sql>) => sql<number>`coalesce(sum(${expr}), 0)::bigint`.mapWith(Number);
  const net = sql`${journalLines.debitPaise} - ${journalLines.creditPaise}`;
  const rows = await db
    .select({
      code: accounts.code,
      name: accounts.name,
      opening: sum(sql`case when ${lt(journalEntries.date, from)} then ${net} else 0 end`),
      movement: sum(sql`case when ${and(gte(journalEntries.date, from), lte(journalEntries.date, to))} then ${net} else 0 end`),
      lines: sql<number>`count(*) filter (where ${and(gte(journalEntries.date, from), lte(journalEntries.date, to))})::int`.mapWith(Number),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.isGroup, false), lte(journalEntries.date, to)))
    .groupBy(accounts.code, accounts.name)
    .orderBy(asc(accounts.code));

  const out: TrialBalanceRow[] = [];
  for (const r of rows) {
    if (r.lines === 0 && r.opening === 0) continue;
    const closing = r.opening + r.movement;
    out.push({ code: r.code, name: r.name, debitPaise: closing > 0 ? closing : 0, creditPaise: closing < 0 ? -closing : 0 });
  }
  return {
    from,
    to,
    rows: out,
    totals: {
      debitPaise: out.reduce((s, r) => s + r.debitPaise, 0),
      creditPaise: out.reduce((s, r) => s + r.creditPaise, 0),
    },
  };
}
