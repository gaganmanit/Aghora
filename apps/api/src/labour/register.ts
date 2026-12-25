import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { systemAccount } from '../accounting/accounts.js';
import { rupees, toCsv } from '../reports/routes.js';
import { labourBalance } from './wages.js';

/** One labourer's line in the register of wages and attendance (Pass 10, 3.7). */
export interface LabourRegisterRow {
  partyId: string;
  name: string;
  sites: string[];
  /** Days worked on the sheets (a half day counts 0.5), and overtime hours. */
  days: string;
  otHours: string;
  earnedPaise: number;
  /** 1150 debits dated in the range: advances paid by voucher, and kharchi from the site's cash. */
  advancesPaise: number;
  kharchiPaise: number;
  /** 2120 debits dated in the range: wages paid, set-offs included. */
  paidPaise: number;
  /** What he is owed at the end of `to` (labour balances). */
  balancePaise: number;
}

export interface LabourRegister {
  from: string;
  to: string;
  projectId: string | null;
  rows: LabourRegisterRow[];
}

/** "25.0" → "25", "12.5" stays. */
const qty = (n: string | null) => String(Number(n ?? 0));

/**
 * Pass 10, 3.7 (research L1): a working register of wages and attendance per labourer. Days,
 * overtime and earnings come from posted wage sheets whose last day falls in the range (a
 * cancelled sheet is left out). Advances, kharchi and payments are what the ledger shows dated
 * in the range; a reversal counts against the side it undoes. With `projectId`, the register
 * lists the labourers on that site's sheets; their money is the labourer's, not the site's.
 */
export async function labourRegister(db: DbOrTx, q: { from: string; to: string; projectId?: string }): Promise<LabourRegister> {
  const advances = (await systemAccount(db, '1150')).id;
  const payable = (await systemAccount(db, '2120')).id;
  const site = q.projectId ? sql`and ws.project_id = ${q.projectId}` : sql``;
  const res = await db.execute<{
    party_id: string; name: string; sites: string[] | null; days: string | null; ot_hours: string | null; earned: string | null;
    advances: string | null; kharchi: string | null; paid: string | null;
  }>(sql`
    with worked as (
      select l.party_id, array_agg(distinct p.code order by p.code) as sites,
        sum(l.days)::text as days, sum(l.ot_hours)::text as ot_hours, sum(l.amount_paise)::text as earned
      from wage_sheet_lines l
      join wage_sheets ws on ws.id = l.sheet_id
      join projects p on p.id = ws.project_id
      where ws.status = 'posted' and ws.to_date between ${q.from} and ${q.to} ${site}
      group by l.party_id
    ),
    money as (
      select jl.party_id,
        sum(case when jl.account_id = ${advances} and je.source_type <> 'site_cash' then (case when je.reversal_of is null then jl.debit_paise else -jl.credit_paise end) else 0 end)::text as advances,
        sum(case when jl.account_id = ${advances} and je.source_type = 'site_cash' then (case when je.reversal_of is null then jl.debit_paise else -jl.credit_paise end) else 0 end)::text as kharchi,
        sum(case when jl.account_id = ${payable} then (case when je.reversal_of is null then jl.debit_paise else -jl.credit_paise end) else 0 end)::text as paid
      from journal_lines jl
      join journal_entries je on je.id = jl.entry_id
      join parties pa on pa.id = jl.party_id and pa.type = 'labour'
      where jl.account_id in (${advances}, ${payable}) and je.date between ${q.from} and ${q.to}
      group by jl.party_id
    ),
    people as (
      select party_id from worked
      ${q.projectId ? sql`` : sql`union select party_id from money`}
    )
    select pe.party_id, pa.name, w.sites, w.days, w.ot_hours, w.earned, m.advances, m.kharchi, m.paid
    from people pe
    join parties pa on pa.id = pe.party_id
    left join worked w on w.party_id = pe.party_id
    left join money m on m.party_id = pe.party_id
    order by pa.name, pe.party_id`);
  // Pass 12, 3.4: a day shared with another job is paid on this sheet; the other job is listed too.
  const halves = await db.execute<{ party_id: string; code: string }>(sql`
    select distinct a.party_id, p.code
    from attendance_shares s
    join attendance a on a.id = s.attendance_id
    join wage_sheets ws on ws.id = a.wage_sheet_id
    join projects p on p.id = s.project_id
    where ws.status = 'posted' and ws.to_date between ${q.from} and ${q.to} ${site}
    order by p.code`);
  const halfSites = new Map<string, string[]>();
  for (const h of halves.rows) halfSites.set(h.party_id, [...(halfSites.get(h.party_id) ?? []), `${h.code} (half day)`]);
  const rows: LabourRegisterRow[] = [];
  for (const r of res.rows) {
    const advancesPaise = Number(r.advances ?? 0);
    const kharchiPaise = Number(r.kharchi ?? 0);
    const paidPaise = Number(r.paid ?? 0);
    const earnedPaise = Number(r.earned ?? 0);
    if (earnedPaise === 0 && advancesPaise === 0 && kharchiPaise === 0 && paidPaise === 0) continue;
    rows.push({
      partyId: r.party_id,
      name: r.name,
      sites: [...(r.sites ?? []), ...(halfSites.get(r.party_id) ?? [])],
      days: qty(r.days),
      otHours: qty(r.ot_hours),
      earnedPaise,
      advancesPaise,
      kharchiPaise,
      paidPaise,
      balancePaise: (await labourBalance(db, r.party_id, q.to)).balancePaise,
    });
  }
  return { from: q.from, to: q.to, projectId: q.projectId ?? null, rows };
}

export const LABOUR_REGISTER_NOTE = 'Working register. Which statutory registers apply to the firm: CA to confirm.';

export function labourRegisterCsv(r: LabourRegister): string {
  const header = ['labourer', 'sites', 'days', 'ot_hours', 'earned', 'advances', 'kharchi', 'paid', `balance_on_${r.to}`];
  const lines: Array<Array<string | number>> = r.rows.map((x) => [
    x.name, x.sites.join(' '), x.days, x.otHours, rupees(x.earnedPaise), rupees(x.advancesPaise), rupees(x.kharchiPaise), rupees(x.paidPaise), rupees(x.balancePaise),
  ]);
  lines.push([LABOUR_REGISTER_NOTE]);
  return toCsv(header, lines);
}
