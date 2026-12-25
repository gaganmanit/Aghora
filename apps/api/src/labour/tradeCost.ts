import { sql } from 'drizzle-orm';
import { TRADE_LABEL, TRADES, type Trade } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';

/**
 * Pass 12, 3.5: own labour cost of a project by trade (read by the job's money, 4.7). Each posted
 * wage sheet line's gross is split over the labourer's attendance rows on that sheet: its overtime
 * to each row's own task by the row's hours, the rest by weight (P 1, H ½). A day worked half here
 * and half on another job (3.4) has half its day's wage costed on that job, as the sheet's journal
 * does; the half here weighs ½. Each part goes to its task's trade; a row with no trade is "Not
 * assigned". Rounding leaves the remainder on the largest share, so each line adds up exactly.
 */
export interface TradeCost {
  trade: Trade | null;
  label: string;
  paise: number;
}

export const NOT_ASSIGNED = 'Not assigned';

/** Splits `total` paise by `weights`, the remainder on the largest share. */
export function splitPaise(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((s, x) => s + x, 0);
  if (sum <= 0 || total === 0) return weights.map(() => 0);
  const parts = weights.map((x) => Math.floor((total * x) / sum));
  const rest = total - parts.reduce((s, x) => s + x, 0);
  let largest = 0;
  weights.forEach((x, i) => {
    if (x > weights[largest]!) largest = i;
  });
  parts[largest]! += rest;
  return parts;
}

export async function labourCostByTrade(db: DbOrTx, projectId: string): Promise<TradeCost[]> {
  const res = await db.execute<{
    sheet_id: string; party_id: string; amount: string; ot: string; rate: string;
    status: 'P' | 'H' | 'A'; ot_hours: string; trade: Trade | null; shared: boolean;
  }>(sql`
    select l.sheet_id, l.party_id, l.amount_paise::text as amount, l.ot_paise::text as ot, l.daily_rate_paise::text as rate,
      a.status, a.ot_hours::text as ot_hours, t.trade, (s.attendance_id is not null) as shared
    from wage_sheet_lines l
    join wage_sheets ws on ws.id = l.sheet_id
    join attendance a on a.wage_sheet_id = ws.id and a.party_id = l.party_id
    left join project_tasks t on t.id = a.task_id
    left join attendance_shares s on s.attendance_id = a.id
    where ws.status = 'posted' and ws.project_id = ${projectId}
    order by l.sheet_id, l.party_id, a.date`);
  const totals = new Map<Trade | null, number>();
  const add = (trade: Trade | null, paise: number) => totals.set(trade, (totals.get(trade) ?? 0) + paise);
  const lines = new Map<string, typeof res.rows>();
  for (const r of res.rows) {
    const key = `${r.sheet_id}/${r.party_id}`;
    lines.set(key, [...(lines.get(key) ?? []), r]);
  }
  for (const rows of lines.values()) {
    const amount = Number(rows[0]!.amount);
    const ot = Number(rows[0]!.ot);
    const rate = Number(rows[0]!.rate);
    // The half worked on another job is costed there, as the sheet's journal posts it.
    const moved = rows.filter((r) => r.shared).reduce((s) => s + Math.round(rate / 2), 0);
    const otParts = splitPaise(ot, rows.map((r) => Number(r.ot_hours)));
    const dayParts = splitPaise(amount - ot - moved, rows.map((r) => (r.status === 'P' ? (r.shared ? 0.5 : 1) : r.status === 'H' ? 0.5 : 0)));
    rows.forEach((r, i) => add(r.trade, otParts[i]! + dayParts[i]!));
  }
  // Halves of other jobs' rows worked here: half that day's wage, to the share's task trade.
  const halves = await db.execute<{ rate: string; trade: Trade | null }>(sql`
    select l.daily_rate_paise::text as rate, t.trade
    from attendance_shares s
    join attendance a on a.id = s.attendance_id
    join wage_sheets ws on ws.id = a.wage_sheet_id and ws.status = 'posted'
    join wage_sheet_lines l on l.sheet_id = ws.id and l.party_id = a.party_id
    left join project_tasks t on t.id = s.task_id
    where s.project_id = ${projectId}`);
  for (const h of halves.rows) add(h.trade, Math.round(Number(h.rate) / 2));
  const order = (t: Trade | null) => (t === null ? TRADES.length : TRADES.indexOf(t));
  return [...totals]
    .filter(([, paise]) => paise !== 0)
    .sort(([a], [b]) => order(a) - order(b))
    .map(([trade, paise]) => ({ trade, label: trade ? TRADE_LABEL[trade] : NOT_ASSIGNED, paise }));
}
