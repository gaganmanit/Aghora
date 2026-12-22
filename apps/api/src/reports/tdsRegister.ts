import { asc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { fyOf, fyRange, TDS_PAYABLE_ACCOUNT, TDS_SECTIONS } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { purchaseBills } from '../db/schema/bills.js';
import { raBills } from '../db/schema/contracts.js';
import { parties } from '../db/schema/masters.js';

export const PAN_MISSING = 'PAN missing (higher TDS may apply)';
/** TDS on channel partner commission. */
const COMMISSION_SECTION = '194H';
/** A deduction posted by hand (a journal voucher crediting TDS payable). */
const OTHER_SECTION = 'Other';
/** Documents whose TDS credits are deductions; any other debit to TDS payable is a deposit. */
const DEDUCTING_SOURCES = ['purchase_bill', 'ra_bill', 'commission'];

export type TdsStatus = 'paid' | 'due' | 'overdue';

export interface TdsMonth {
  month: string;
  section: string;
  deductedPaise: number;
  depositedPaise: number;
  shortPaise: number;
  dueOn: string;
  status: TdsStatus;
}

export interface TdsParty {
  partyId: string;
  name: string;
  pan: string | null;
  section: string;
  deductedPaise: number;
  note: string | null;
}

export interface TdsRegister {
  fy: string;
  today: string;
  months: TdsMonth[];
  parties: TdsParty[];
}

/** TDS deducted in a month is due on the 7th of the next month; March's on 30 April. */
export function tdsDueOn(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  if (m === 3) return `${y}-04-30`;
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return `${next}-07`;
}

const sectionOrder = (s: string) => {
  const i = (TDS_SECTIONS as readonly string[]).indexOf(s);
  return i >= 0 ? i : s === COMMISSION_SECTION ? TDS_SECTIONS.length : TDS_SECTIONS.length + 1;
};

/**
 * TDS deducted against TDS deposited, by month and section, for one financial year.
 * Deducted: credits to 2140 TDS Payable from posted purchase bills and RA bills (their
 * section) and commissions (194H), less the reversal of a cancelled one, in the month of the
 * original posting. Deposited: every other debit to 2140 (the challan payments), less the
 * reversals of cancelled ones, applied to the oldest unpaid month first, across years, so March's TDS paid in April counts.
 * A month is overdue when something is short and `today` is after its due date.
 */
export async function tdsRegister(db: DbOrTx, fy: string, today = todayIst()): Promise<TdsRegister> {
  const tds = await systemAccount(db, TDS_PAYABLE_ACCOUNT);
  const original = alias(journalEntries, 'original');
  const lines = await db
    .select({
      date: sql<string>`coalesce(${original.date}, ${journalEntries.date})::text`,
      sourceType: journalEntries.sourceType,
      partyId: journalLines.partyId,
      debit: journalLines.debitPaise,
      credit: journalLines.creditPaise,
      reversal: sql<boolean>`${journalEntries.reversalOf} is not null`,
      billSection: purchaseBills.tdsSection,
      raSection: raBills.tdsSection,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(original, eq(original.id, journalEntries.reversalOf))
    .leftJoin(purchaseBills, sql`${journalEntries.sourceType} = 'purchase_bill' and ${purchaseBills.id} = ${journalEntries.sourceId}`)
    .leftJoin(raBills, sql`${journalEntries.sourceType} = 'ra_bill' and ${raBills.id} = ${journalEntries.sourceId}`)
    .where(eq(journalLines.accountId, tds.id))
    .orderBy(asc(journalEntries.date));

  const deducted = new Map<string, number>();
  const byParty = new Map<string, number>();
  let deposits = 0;
  for (const l of lines) {
    const document = DEDUCTING_SOURCES.includes(l.sourceType);
    // A challan payment (a debit), or the reversal of one (a credit undoing it): deposits, debit
    // minus credit. A hand-posted credit is a deduction under "Other", and its reversal undoes it.
    if (!document && (l.reversal ? l.credit > 0 : l.debit > 0)) {
      deposits += l.debit - l.credit;
      continue;
    }
    const section = l.sourceType === 'commission' ? COMMISSION_SECTION : (l.billSection ?? l.raSection ?? OTHER_SECTION);
    const amount = l.credit - l.debit;
    const key = `${l.date.slice(0, 7)}|${section}`;
    deducted.set(key, (deducted.get(key) ?? 0) + amount);
    if (l.partyId && fyOf(l.date) === fy) {
      const pk = `${l.partyId}|${section}`;
      byParty.set(pk, (byParty.get(pk) ?? 0) + amount);
    }
  }

  const all = [...deducted.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([key, amount]) => {
      const [month, section] = key.split('|') as [string, string];
      return { month, section, amount };
    })
    .sort((a, b) => a.month.localeCompare(b.month) || sectionOrder(a.section) - sectionOrder(b.section));
  let left = deposits;
  const range = fyRange(fy);
  const months: TdsMonth[] = [];
  for (const r of all) {
    const depositedPaise = Math.max(0, Math.min(left, r.amount));
    left -= depositedPaise;
    if (`${r.month}-01` < range.from || `${r.month}-01` > range.to) continue;
    const shortPaise = r.amount - depositedPaise;
    const dueOn = tdsDueOn(r.month);
    const status: TdsStatus = shortPaise <= 0 ? 'paid' : today > dueOn ? 'overdue' : 'due';
    months.push({ month: r.month, section: r.section, deductedPaise: r.amount, depositedPaise, shortPaise, dueOn, status });
  }

  const ids = [...new Set([...byParty.keys()].map((k) => k.split('|')[0]!))];
  const info = new Map(
    ids.length === 0
      ? []
      : (await db.select({ id: parties.id, name: parties.name, pan: parties.pan }).from(parties).where(inArray(parties.id, ids))).map((p) => [p.id, p]),
  );
  const partyRows: TdsParty[] = [...byParty.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([key, deductedPaise]) => {
      const [partyId, section] = key.split('|') as [string, string];
      const p = info.get(partyId);
      const pan = p?.pan ?? null;
      return { partyId, name: p?.name ?? '', pan, section, deductedPaise, note: pan ? null : PAN_MISSING };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || sectionOrder(a.section) - sectionOrder(b.section));

  return { fy, today, months, parties: partyRows };
}
