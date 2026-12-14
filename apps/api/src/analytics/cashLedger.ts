import { and, eq, gte, lte, ne, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { DomainError } from '../errors.js';

/** Refuse an inaccurate monetary result rather than round beyond JS's integer range. */
export function cashPaise(value: string | number | bigint): number {
  const n = BigInt(value);
  if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) throw new DomainError('ANALYTICS_AMOUNT_RANGE', 422, 'The cash total exceeds the supported amount range.');
  return Number(n);
}
export const addCash = (a: number, b: number) => cashPaise(BigInt(a) + BigInt(b));

// A line's explicit project wins. Otherwise only a single distinct entry project
// provides evidence of attribution. A split entry never supplies invented shares.
const lineProject = sql<string | null>`coalesce(${journalLines.projectId}::text, (
  select case when count(distinct p.project_id) = 1 then min(p.project_id::text) end
  from journal_lines p where p.entry_id = ${journalLines.entryId}
))`;

/** Dated external net cash movement per entry, independent of current source status. */
export async function datedCash(db: DbOrTx, f: { projectId?: string; from?: string; to?: string }) {
  return db.select({
    id: journalEntries.id,
    ref: journalEntries.entryNo,
    date: journalEntries.date,
    paise: sql<string>`sum(${journalLines.debitPaise} - ${journalLines.creditPaise})::text`.mapWith(cashPaise),
  }).from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(
      eq(accounts.isCashBank, true), eq(accounts.isGroup, false),
      ne(journalEntries.sourceType, 'contra_voucher'),
      // Cash-only journals move funds internally even when raised by legacy clients
      // without the contra source type. Exclude those before project attribution.
      sql`exists (select 1 from journal_lines x join accounts a on a.id = x.account_id
        where x.entry_id = ${journalEntries.id} and a.is_cash_bank = false)`,
      f.projectId ? sql`${lineProject} = ${f.projectId}` : undefined,
      f.from ? gte(journalEntries.date, f.from) : undefined,
      f.to ? lte(journalEntries.date, f.to) : undefined,
    )).groupBy(journalEntries.id, journalEntries.entryNo, journalEntries.date)
    .orderBy(journalEntries.date, journalEntries.id);
}

/** Residual wage accruals after known settlements/adjustments, oldest settled first. */
export async function wageEstimates(db: DbOrTx, f: { today: string; projectId?: string }) {
  const rows = await db.select({
    id: journalLines.id, partyId: journalLines.partyId, date: journalEntries.date,
    debitPaise: journalLines.debitPaise, creditPaise: journalLines.creditPaise,
  }).from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(accounts.systemKey, '2120'), f.projectId ? sql`${lineProject} = ${f.projectId}` : undefined));
  const byParty = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = row.partyId ?? '';
    const list = byParty.get(key) ?? [];
    list.push(row); byParty.set(key, list);
  }
  const out: Array<{ due: string; paise: number }> = [];
  for (const lines of byParty.values()) {
    let remaining = lines.reduce((n, l) => addCash(n, addCash(l.creditPaise, -l.debitPaise)), 0);
    for (const line of lines.filter((l) => l.creditPaise > 0).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))) {
      if (remaining <= 0) break;
      const paise = Math.min(remaining, line.creditPaise);
      remaining -= paise;
      out.push({ due: line.date > f.today ? line.date : f.today, paise });
    }
  }
  return out;
}
