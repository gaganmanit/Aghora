import { eq, inArray, sql } from 'drizzle-orm';
import { can, type Role } from '@aghora/shared';
import { daysBetween, openInvoices, plusDays } from '../analytics/outstanding.js';
import type { DbOrTx } from '../db/client.js';
import { jvAgreements } from '../db/schema/jv.js';
import { projects } from '../db/schema/masters.js';
import { units } from '../db/schema/sales.js';
import { reraAccount } from '../jv/rera.js';
import { listBookings } from '../sales/bookings.js';
import { lastCalls, type LastCall } from '../sales/collectionNotes.js';
import { readyToDemand, type ReadyToDemandRow } from '../sales/readyToDemand.js';
import { receivablesAging } from '../sales/receivables.js';

/**
 * Pass 9, 4.9: design 9 "Collections" (docs/research/dashboards/pass-09.md). One read for the
 * office: what is overdue and from whom, what falls due in 30 days, what came in by month, which
 * stages are done on site with no demand (Group 2's `readyToDemand`, which honours each stage's
 * Done when link), demands raised but not posted, and per project the units, money and RERA
 * account (`reraAccount`, counted from the designation date). `openInvoices` is read once.
 */

export interface CollectionDemand {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  clientPartyId: string;
  clientName: string;
  phone: string | null;
  /** Pass 12, 4.10: 'bill' for a works booking's running or final bill. */
  kind: 'stage' | 'extra' | 'bill';
  /** "Plinth", "Extra 1: Puja room", or "Running bill 2". */
  name: string;
  invoiceId: string;
  docNo: string | null;
  /** The demand's due date, or its invoice date when it has none. */
  dueDate: string;
  amountPaise: number;
  /** Unpaid by first-in-first-out allocation of the client's receipts: an allocation, not the buyer's instruction. */
  unpaidPaise: number;
  daysLate: number;
  /** Pass 13, 2.4: the latest call note on this demand, with its promise, or null. */
  lastCall: LastCall | null;
}

export interface UnpostedDemand {
  bookingId: string;
  bookingNo: string;
  clientName: string;
  name: string;
  invoiceId: string;
  docNo: string | null;
  totalPaise: number;
  status: string;
}

export interface CollectionsProject {
  projectId: string;
  code: string;
  name: string;
  type: string;
  units: { sold: number; booked: number; held: number; available: number };
  /** Agreement values of live bookings, before GST. */
  bookedValuePaise: number;
  /** Posted demands, with GST. */
  demandedPaise: number;
  receivedPaise: number;
  /** Development projects only; `configured: false` until the RERA bank ledger is set. */
  rera: null | { configured: false } | { configured: true; accountName: string | null; requiredPaise: number; balancePaise: number; shortPaise: number; jvAgreementId: string | null };
}

const monthOf = (date: string) => date.slice(0, 7);
function lastMonths(today: string, n: number): string[] {
  const [y, m] = today.split('-').map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}

export async function collections(db: DbOrTx, opts: { projectId?: string; today: string; role: Role }) {
  const { projectId, today } = opts;
  const inProject = (col: unknown) => (projectId ? sql`${col} = ${projectId}` : sql`true`);

  // A: posted demands (stages and agreed extras) of live bookings.
  const demandRows = await db.execute<{
    booking_id: string; booking_no: string; project_id: string; project_code: string; client_id: string; client: string; phone: string | null;
    kind: 'stage' | 'extra' | 'bill'; name: string; invoice_id: string; doc_no: string | null; due: string; total_paise: string;
  }>(sql`
    with d as (
      select s.booking_id, 'stage' as kind, s.line_no as ord, s.name, s.sales_invoice_id, s.due_date from booking_stages s
      union all
      select e.booking_id, 'extra', 1000 + e.extra_no, 'Extra ' || e.extra_no || ': ' || e.description, e.sales_invoice_id, e.due_date
      from booking_extras e where e.status = 'agreed'
      union all
      select wb.booking_id, 'bill', 2000 + wb.bill_no, case when wb.kind = 'final' then 'Final bill' else 'Running bill ' || wb.bill_no end, wb.sales_invoice_id, null::date
      from works_bills wb)
    select b.id as booking_id, b.booking_no, b.project_id, pr.code as project_code, p.id as client_id, p.name as client, p.phone,
           d.kind, d.name, i.id as invoice_id, i.doc_no, coalesce(d.due_date, i.invoice_date)::text as due, i.total_paise
    from d
    join bookings b on b.id = d.booking_id and b.stage <> 'cancelled'
    join projects pr on pr.id = b.project_id
    join parties p on p.id = b.client_party_id
    join sales_invoices i on i.id = d.sales_invoice_id and i.status = 'posted'
    where ${inProject(sql`b.project_id`)}
    order by b.booking_no, d.ord`);
  const open = new Map((await openInvoices(db)).map((o) => [o.id, o.outstandingPaise]));
  const demands: CollectionDemand[] = demandRows.rows.map((r) => ({
    bookingId: r.booking_id,
    bookingNo: r.booking_no,
    projectId: r.project_id,
    projectCode: r.project_code,
    clientPartyId: r.client_id,
    clientName: r.client,
    phone: r.phone,
    kind: r.kind,
    name: r.name,
    invoiceId: r.invoice_id,
    docNo: r.doc_no,
    dueDate: r.due,
    amountPaise: Number(r.total_paise),
    unpaidPaise: open.get(r.invoice_id) ?? 0,
    daysLate: Math.max(0, daysBetween(r.due, today)),
    lastCall: null,
  }));
  const calls = await lastCalls(db, demands.filter((d) => d.unpaidPaise > 0).map((d) => d.invoiceId));
  for (const d of demands) d.lastCall = calls.get(d.invoiceId) ?? null;
  const byDue = (a: CollectionDemand, b: CollectionDemand) => a.dueDate.localeCompare(b.dueDate) || a.bookingNo.localeCompare(b.bookingNo);
  const overdue = demands.filter((d) => d.unpaidPaise > 0 && d.dueDate < today).sort(byDue);
  const horizon = plusDays(today, 30);
  const dueSoon = demands.filter((d) => d.unpaidPaise > 0 && d.dueDate >= today && d.dueDate <= horizon).sort(byDue);
  const thisMonth = demands.filter((d) => monthOf(d.dueDate) === monthOf(today));
  const monthDues = thisMonth.length
    ? { duePaise: thisMonth.reduce((s, d) => s + d.amountPaise, 0), paidPaise: thisMonth.reduce((s, d) => s + d.amountPaise - d.unpaidPaise, 0) }
    : null;

  // B: money in by month (token and payment receipts on posted vouchers), gross of the buyer's TDS.
  const months = lastMonths(today, 6);
  const collectedRows = await db.execute<{ month: string; paise: string; tds_paise: string }>(sql`
    select to_char(v.date, 'YYYY-MM') as month, sum(r.amount_paise) as paise, sum(r.tds_paise) as tds_paise
    from booking_receipts r
    join vouchers v on v.id = r.voucher_id and v.status = 'posted'
    join bookings b on b.id = r.booking_id
    where r.kind in ('token', 'payment') and v.date between ${`${months[0]}-01`} and ${today}
      and ${inProject(sql`b.project_id`)}
    group by 1`);
  const got = new Map(collectedRows.rows.map((r) => [r.month, r]));
  const collected = months.map((month) => ({ month, paise: Number(got.get(month)?.paise ?? 0), tdsPaise: Number(got.get(month)?.tds_paise ?? 0) }));

  // C: done on site, not demanded (Group 2).
  const ready: ReadyToDemandRow[] = await readyToDemand(db, { projectId });

  // D: demands raised and not yet posted.
  const unpostedRows = await db.execute<{ booking_id: string; booking_no: string; client: string; name: string; invoice_id: string; doc_no: string | null; total_paise: string; status: string }>(sql`
    with d as (
      select s.booking_id, s.line_no as ord, s.name, s.sales_invoice_id from booking_stages s
      union all
      select e.booking_id, 1000 + e.extra_no, 'Extra ' || e.extra_no || ': ' || e.description, e.sales_invoice_id from booking_extras e
      union all
      select wb.booking_id, 2000 + wb.bill_no, case when wb.kind = 'final' then 'Final bill' else 'Running bill ' || wb.bill_no end, wb.sales_invoice_id from works_bills wb)
    select b.id as booking_id, b.booking_no, p.name as client, d.name, i.id as invoice_id, i.doc_no, i.total_paise, i.status
    from d
    join bookings b on b.id = d.booking_id and b.stage <> 'cancelled'
    join parties p on p.id = b.client_party_id
    join sales_invoices i on i.id = d.sales_invoice_id
    where i.status in ('draft', 'submitted', 'verified') and ${inProject(sql`b.project_id`)}
    order by b.booking_no, d.ord`);
  const unposted: UnpostedDemand[] = unpostedRows.rows.map((r) => ({
    bookingId: r.booking_id, bookingNo: r.booking_no, clientName: r.client, name: r.name, invoiceId: r.invoice_id, docNo: r.doc_no, totalPaise: Number(r.total_paise), status: r.status,
  }));

  // Projects: units by status, booked value, demanded and received, RERA.
  const live = (await listBookings(db, { projectId })).filter((b) => b.stage !== 'cancelled');
  const unitRows = await db
    .select({ projectId: units.projectId, status: units.status, n: sql<number>`count(*)::int` })
    .from(units)
    .where(projectId ? eq(units.projectId, projectId) : undefined)
    .groupBy(units.projectId, units.status);
  const ids = [...new Set([...live.map((b) => b.projectId), ...unitRows.map((u) => u.projectId)])];
  const projectRows = ids.length ? await db.select().from(projects).where(inArray(projects.id, ids)) : [];
  const agreements = ids.length ? await db.select({ id: jvAgreements.id, projectId: jvAgreements.projectId }).from(jvAgreements).where(inArray(jvAgreements.projectId, ids)) : [];
  const projectsOut: CollectionsProject[] = [];
  for (const p of projectRows.sort((a, b) => a.code.localeCompare(b.code))) {
    const mine = live.filter((b) => b.projectId === p.id);
    const count = (s: string) => unitRows.find((u) => u.projectId === p.id && u.status === s)?.n ?? 0;
    let rera: CollectionsProject['rera'] = null;
    if (p.type === 'development') {
      if (!p.reraAccountId) rera = { configured: false };
      else {
        const a = await reraAccount(db, p.id);
        rera = { configured: true, accountName: a.accountName, requiredPaise: a.requiredPaise, balancePaise: a.balancePaise, shortPaise: a.shortPaise, jvAgreementId: agreements.find((g) => g.projectId === p.id)?.id ?? null };
      }
    }
    projectsOut.push({
      projectId: p.id,
      code: p.code,
      name: p.name,
      type: p.type,
      units: { sold: count('sold'), booked: count('booked'), held: count('held'), available: count('available') },
      bookedValuePaise: mine.reduce((s, b) => s + Number(b.agreementValuePaise), 0),
      demandedPaise: mine.reduce((s, b) => s + Number(b.demandedPaise ?? 0), 0),
      receivedPaise: mine.reduce((s, b) => s + Number(b.receivedPaise ?? 0), 0),
      rera,
    });
  }

  // Ageing of all client debtors from the ledger (all clients, by invoice date).
  const aged = await receivablesAging(db, today);

  return {
    asOf: today,
    projectId: projectId ?? null,
    hasBookings: live.length > 0,
    canDemand: can(opts.role, 'bills.create'),
    totals: {
      overduePaise: overdue.reduce((s, d) => s + d.unpaidPaise, 0),
      overdueBuyers: new Set(overdue.map((d) => d.clientPartyId)).size,
      dueIn30Paise: dueSoon.reduce((s, d) => s + d.unpaidPaise, 0),
      collectedThisMonthPaise: collected[collected.length - 1]!.paise,
      collectedTdsThisMonthPaise: collected[collected.length - 1]!.tdsPaise,
      readyCount: ready.length,
      unpostedCount: unposted.length,
    },
    overdue,
    dueSoon,
    monthDues,
    collected,
    ready,
    unposted,
    projects: projectsOut,
    aging: aged.totals,
  };
}
export type CollectionsRead = Awaited<ReturnType<typeof collections>>;

