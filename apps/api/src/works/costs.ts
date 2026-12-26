import { and, asc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { areaValuePaise, TRADES, type Trade } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { raBillLines, raBills, rateCardItems, workOrderItems } from '../db/schema/contracts.js';
import { bookings, jobLines } from '../db/schema/sales.js';
import { siteCashEntries } from '../db/schema/site.js';
import { labourCostByTrade, splitPaise } from '../labour/tradeCost.js';
import { materialCostByTrade } from '../procurement/stock.js';
import { jobLinesOf } from './jobLines.js';

/**
 * Pass 12, Group 4: a works job's cost. 4.6: the budget from its lines at our cost rate; 4.7: the
 * cost by trade, from the books.
 */

/**
 * The job's budget at our cost: Σ round(agreed quantity × cost rate) over its lines (quoted and
 * extra). A line with no cost rate is left out and named in `notInBudget`.
 */
export async function jobBudgetPaise(db: DbOrTx, bookingId: string): Promise<{ totalPaise: number; notInBudget: Array<{ lineNo: number; description: string }> }> {
  const lines = await jobLinesOf(db, bookingId);
  let totalPaise = 0;
  const notInBudget: Array<{ lineNo: number; description: string }> = [];
  for (const l of lines) {
    if (l.costRatePaise === null || l.costRatePaise === undefined) notInBudget.push({ lineNo: l.lineNo, description: l.description });
    else totalPaise += areaValuePaise(l.agreedQty, l.costRatePaise);
  }
  return { totalPaise, notInBudget };
}

// --- 4.7: one job's cost by trade -----------------------------------------------------------------

export interface JobTradeCost {
  trade: Trade;
  labourPaise: number;
  contractorPaise: number;
  materialPaise: number;
}

/** The project's cost in the books: posted journal lines on 5100 to 5699 for the project, debit less credit. */
export async function projectLedgerCost(db: DbOrTx, projectId: string): Promise<number> {
  const [r] = await db
    .select({ paise: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalLines.projectId, projectId), sql`${accounts.code} between ${COST_FROM} and ${COST_TO}`));
  return r?.paise ?? 0;
}

const COST_FROM = '5100';
const COST_TO = '5699';

/**
 * Each posted RA bill's cost on the project (its journal's 5100 to 5699 lines for the project),
 * split over its lines by amount; each line's trade is its work order item's job line's trade (4.2),
 * else its rate card item's (4.1). Untagged parts are left for Not assigned.
 */
async function contractorCostByTrade(db: DbOrTx, projectId: string): Promise<Map<Trade, number>> {
  const bills = await db
    .select({
      id: raBills.id,
      paise: sql<number>`coalesce((select sum(jl.debit_paise - jl.credit_paise) from ${journalLines} jl join ${accounts} a on a.id = jl.account_id
        where jl.entry_id = ${raBills.journalEntryId} and jl.project_id = ${projectId} and a.code between ${COST_FROM} and ${COST_TO}), 0)::bigint`.mapWith(Number),
    })
    .from(raBills)
    .where(and(eq(raBills.projectId, projectId), eq(raBills.status, 'posted')));
  const out = new Map<Trade, number>();
  if (bills.length === 0) return out;
  const lines = await db
    .select({ billId: raBillLines.raBillId, lineNo: raBillLines.lineNo, amount: raBillLines.taxablePaise, trade: sql<Trade | null>`coalesce(${jobLines.trade}, ${rateCardItems.trade})` })
    .from(raBillLines)
    .innerJoin(workOrderItems, eq(workOrderItems.id, raBillLines.woItemId))
    .leftJoin(jobLines, eq(jobLines.id, workOrderItems.jobLineId))
    .leftJoin(rateCardItems, eq(rateCardItems.id, workOrderItems.rateItemId))
    .where(inArray(raBillLines.raBillId, bills.map((b) => b.id)))
    .orderBy(asc(raBillLines.raBillId), asc(raBillLines.lineNo));
  for (const b of bills) {
    const of = lines.filter((l) => l.billId === b.id);
    const parts = splitPaise(b.paise, of.map((l) => Math.max(0, l.amount)));
    of.forEach((l, i) => {
      if (l.trade) out.set(l.trade, (out.get(l.trade) ?? 0) + parts[i]!);
    });
  }
  return out;
}

/**
 * Posted site cash spends with a trade, on a cost account (5100 to 5699), by kind of cost (review
 * M-5): on wages (5200) labour, on sub-contractor accounts (5300 to 5399) contractor, else material.
 */
async function cashSpendByTrade(db: DbOrTx, projectId: string): Promise<Array<{ trade: Trade; kind: 'labour' | 'contractor' | 'material'; paise: number }>> {
  const kind = sql<'labour' | 'contractor' | 'material'>`case when ${accounts.code} = '5200' then 'labour' when ${accounts.code} between '5300' and '5399' then 'contractor' else 'material' end`;
  const rows = await db
    .select({ trade: siteCashEntries.trade, kind, paise: sql<number>`sum(${siteCashEntries.amountPaise})::bigint`.mapWith(Number) })
    .from(siteCashEntries)
    .innerJoin(accounts, eq(accounts.id, siteCashEntries.accountId))
    .where(and(eq(siteCashEntries.projectId, projectId), eq(siteCashEntries.kind, 'spend'), eq(siteCashEntries.status, 'posted'), isNotNull(siteCashEntries.trade), sql`${accounts.code} between ${COST_FROM} and ${COST_TO}`))
    .groupBy(siteCashEntries.trade, kind);
  return rows.map((r) => ({ trade: r.trade as Trade, kind: r.kind, paise: r.paise }));
}

/**
 * The job's cost by trade, every figure from posted records whose journals hit 5100 to 5699 for
 * the job's project: own labour (3.5's split of posted wage sheets), contractors (posted RA bills by
 * line), material (stock issues less returns by their trade, 3.7, and posted site cash spends with a
 * trade, 3.8; a spend on wages or a sub-contractor account counts as labour or contractor, review M-5). Not assigned is the books less what is tagged; `shared` when the project has more
 * than one live booking.
 */
export async function jobCostByTrade(db: DbOrTx, bookingId: string): Promise<{ byTrade: JobTradeCost[]; notAssignedPaise: number; ledgerPaise: number; shared: boolean }> {
  const [b] = await db.select({ projectId: bookings.projectId }).from(bookings).where(eq(bookings.id, bookingId));
  if (!b?.projectId) return { byTrade: [], notAssignedPaise: 0, ledgerPaise: 0, shared: false };
  const projectId = b.projectId;
  const [live] = await db.select({ n: sql<number>`count(*)::int` }).from(bookings).where(and(eq(bookings.projectId, projectId), ne(bookings.stage, 'cancelled')));
  const [labour, contractor, stock, cash, ledgerPaise] = await Promise.all([
    labourCostByTrade(db, projectId),
    contractorCostByTrade(db, projectId),
    materialCostByTrade(db, projectId),
    cashSpendByTrade(db, projectId),
    projectLedgerCost(db, projectId),
  ]);
  const rows = new Map<Trade, JobTradeCost>();
  const row = (t: Trade) => rows.get(t) ?? rows.set(t, { trade: t, labourPaise: 0, contractorPaise: 0, materialPaise: 0 }).get(t)!;
  for (const l of labour) if (l.trade) row(l.trade).labourPaise += l.paise;
  for (const [t, paise] of contractor) row(t).contractorPaise += paise;
  for (const s of stock) if (s.trade) row(s.trade).materialPaise += s.paise;
  for (const c of cash) row(c.trade)[`${c.kind}Paise`] += c.paise;
  const byTrade = [...rows.values()].sort((x, y) => TRADES.indexOf(x.trade) - TRADES.indexOf(y.trade));
  const assigned = byTrade.reduce((s, r) => s + r.labourPaise + r.contractorPaise + r.materialPaise, 0);
  return { byTrade, notAssignedPaise: ledgerPaise - assigned, ledgerPaise, shared: (live?.n ?? 0) > 1 };
}
