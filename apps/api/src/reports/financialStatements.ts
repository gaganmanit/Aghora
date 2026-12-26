import { and, asc, eq, gte, lt, lte, sql, type SQL } from 'drizzle-orm';
import { fyOf, fyRange } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines, type AccountKind } from '../db/schema/accounting.js';

/**
 * A heading of a statement: a group account of the chart with the ledgers under it, or one
 * of the balance sheet's profit lines (no account, no code). Amounts are on the heading's
 * natural side: debit for assets and expenses, credit for liabilities, funds and income.
 */
export interface Group {
  accountId: string | null;
  code: string;
  name: string;
  amountPaise: number;
  children?: Group[];
}

export interface ProfitAndLoss {
  from: string;
  to: string;
  income: Group[];
  expenses: Group[];
  totalIncomePaise: number;
  totalExpensePaise: number;
  profitPaise: number;
}

export interface BalanceSheet {
  asOf: string;
  fyStart: string;
  assets: Group[];
  liabilities: Group[];
  funds: Group[];
  profitThisYearPaise: number;
  profitEarlierYearsPaise: number;
  totalAssetsPaise: number;
  totalLiabilitiesAndFundsPaise: number;
}

export const PROFIT_THIS_YEAR = 'Profit this year (not yet shared)';
export const PROFIT_EARLIER_YEARS = 'Profit of earlier years';

interface Balance {
  id: string;
  code: string;
  name: string;
  kind: AccountKind;
  parentId: string | null;
  /** Debit minus credit. */
  net: number;
}

/**
 * Net (debit minus credit) of every ledger with a movement in the dates, with its kind and
 * parent. Journal entries exist only once a document is posted (drafts never post), and a
 * cancelled document's reversal nets its entry to nil.
 */
async function balances(db: DbOrTx, dates: SQL | undefined): Promise<Balance[]> {
  const rows = await db
    .select({
      id: accounts.id,
      code: accounts.code,
      name: accounts.name,
      kind: accounts.kind,
      parentId: accounts.parentId,
      net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.isGroup, false), dates))
    .groupBy(accounts.id)
    .orderBy(asc(accounts.code));
  return rows.filter((r) => r.net !== 0);
}

/** Group accounts by id, to name each ledger's heading. */
async function groupAccounts(db: DbOrTx): Promise<Map<string, { id: string; code: string; name: string }>> {
  const rows = await db.select({ id: accounts.id, code: accounts.code, name: accounts.name }).from(accounts).where(eq(accounts.isGroup, true));
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * The ledgers of the given kinds under their parent group, each amount on the natural side
 * (`sign` 1 for debit, -1 for credit). Headings follow the chart's order.
 */
function grouped(
  rows: readonly Balance[],
  kinds: readonly AccountKind[],
  sign: 1 | -1,
  heads: Map<string, { id: string; code: string; name: string }>,
): Group[] {
  const byHead = new Map<string, Group>();
  for (const r of rows) {
    if (!kinds.includes(r.kind)) continue;
    const head = r.parentId ? heads.get(r.parentId) : undefined;
    const key = head?.id ?? r.id;
    const group = byHead.get(key) ?? { accountId: key, code: head?.code ?? r.code, name: head?.name ?? r.name, amountPaise: 0, children: [] };
    const amountPaise = sign * r.net;
    group.amountPaise += amountPaise;
    group.children!.push({ accountId: r.id, code: r.code, name: r.name, amountPaise });
    byHead.set(key, group);
  }
  return [...byHead.values()].sort((a, b) => a.code.localeCompare(b.code));
}

const total = (groups: readonly Group[]) => groups.reduce((s, g) => s + g.amountPaise, 0);

/** Income less expenses of the ledgers given (credit minus debit of both). */
const profitOf = (rows: readonly Balance[]) =>
  rows.reduce((s, r) => s + (r.kind === 'income' || r.kind === 'expense' ? -r.net : 0), 0);

/**
 * Profit and loss for the dates (inclusive): income is credit minus debit, expenses debit
 * minus credit, each under its group of the chart. Only posted entries count.
 */
export async function profitAndLoss(db: DbOrTx, from: string, to: string): Promise<ProfitAndLoss> {
  const rows = await balances(db, and(gte(journalEntries.date, from), lte(journalEntries.date, to)));
  const heads = await groupAccounts(db);
  const income = grouped(rows, ['income'], -1, heads);
  const expenses = grouped(rows, ['expense'], 1, heads);
  const totalIncomePaise = total(income);
  const totalExpensePaise = total(expenses);
  return { from, to, income, expenses, totalIncomePaise, totalExpensePaise, profitPaise: totalIncomePaise - totalExpensePaise };
}

/**
 * Balance sheet as at `asOf`: assets (debit balances), liabilities and partners' funds (credit
 * balances). The current financial year's profit to `asOf` shows in funds as "Profit this year
 * (not yet shared)"; income and expenses of earlier years as "Profit of earlier years", until
 * partner year-end entries move them to the partners. Profit transferred to partners (3300) is
 * netted into the profit line of the year it is dated in, so it shows as nil once shared. Both
 * sides agree because every entry balances.
 */
export async function balanceSheet(db: DbOrTx, asOf: string): Promise<BalanceSheet> {
  const fyStart = fyRange(fyOf(asOf)).from;
  const all = await balances(db, lte(journalEntries.date, asOf));
  const heads = await groupAccounts(db);
  const earlier = await balances(db, lt(journalEntries.date, fyStart));
  // Pass 8, 1.4: profit moved to the partners (3300) is netted into the profit line of its year.
  const [shared] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, '3300'));
  const sharedNet = (list: readonly Balance[]) => list.find((r) => r.id === shared?.id)?.net ?? 0;
  const rows = all.filter((r) => r.id !== shared?.id);
  const profitEarlierYearsPaise = profitOf(earlier) - sharedNet(earlier);
  const profitThisYearPaise = profitOf(all) - sharedNet(all) - profitEarlierYearsPaise;

  const assets = grouped(rows, ['asset'], 1, heads);
  const liabilities = grouped(rows, ['liability'], -1, heads);
  const funds = grouped(rows, ['equity'], -1, heads);
  if (profitEarlierYearsPaise !== 0) funds.push({ accountId: null, code: '', name: PROFIT_EARLIER_YEARS, amountPaise: profitEarlierYearsPaise });
  funds.push({ accountId: null, code: '', name: PROFIT_THIS_YEAR, amountPaise: profitThisYearPaise });
  return {
    asOf,
    fyStart,
    assets,
    liabilities,
    funds,
    profitThisYearPaise,
    profitEarlierYearsPaise,
    totalAssetsPaise: total(assets),
    totalLiabilitiesAndFundsPaise: total(liabilities) + total(funds),
  };
}

/** CSV rows (Section, Group, Code, Name, Amount in paise) of one side of a statement. */
export function statementRows(section: string, groups: readonly Group[]): Array<[string, string, string, string, number]> {
  return groups.flatMap((g) =>
    g.children
      ? [...g.children.map((c): [string, string, string, string, number] => [section, g.name, c.code, c.name, c.amountPaise]), [section, g.name, g.code, `Total ${g.name}`, g.amountPaise]]
      : [[section, g.name, g.code, g.name, g.amountPaise] as [string, string, string, string, number]],
  );
}
