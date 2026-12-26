import { and, eq, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { openInvoices } from '../analytics/outstanding.js';
import { salesInvoices } from '../db/schema/bills.js';
import { workOrders } from '../db/schema/contracts.js';
import { attendance } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookingStages, bookings, worksBills } from '../db/schema/sales.js';
import { dailyReports } from '../db/schema/site.js';
import type { EscalationItem, EscalationSource } from './escalations.js';
import { dateText, rupeesText } from './text.js';

const HOUR = 3_600_000;
const minusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
/** 7 pm IST on a date: a report not sent by then is missing. */
const sevenPm = (date: string) => new Date(Date.parse(`${date}T19:00:00+05:30`));
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));

/**
 * Active sites with work on a day (attendance marked, or an issued work order not closed)
 * and no report sent for it, from 7 pm IST. Today and earlier days stay listed until they
 * have had time to reach the rule's last level (then a day more), so a site that stays
 * silent overnight still escalates.
 */
const dprMissing: EscalationSource = {
  label: 'No daily report by 7 pm',
  async list(db, rule, now) {
    const items: EscalationItem[] = [];
    const keepHours = rule.level3Hours + 24;
    for (let back = 0; back < 8; back++) {
      const day = minusDays(todayIst(now), back);
      const since = sevenPm(day);
      const age = (now.getTime() - since.getTime()) / HOUR;
      if (age < 0) continue;
      if (age > keepHours) break;
      const rows = await db
        .select({ id: projects.id, code: projects.code, name: projects.name })
        .from(projects)
        .where(
          and(
            eq(projects.status, 'active'),
            sql`(exists (select 1 from ${attendance} where ${attendance.projectId} = ${projects.id} and ${attendance.date} = ${day})
              or exists (select 1 from ${workOrders} where ${workOrders.projectId} = ${projects.id} and ${workOrders.status} = 'posted'
                and ${workOrders.workStatus} = 'open' and ${workOrders.woDate} <= ${day}))`,
            sql`not exists (select 1 from ${dailyReports} where ${dailyReports.projectId} = ${projects.id} and ${dailyReports.reportDate} = ${day}
              and ${dailyReports.status} in ('submitted', 'verified', 'posted'))`,
          ),
        );
      for (const p of rows) {
        items.push({
          entityType: 'project_day',
          entityId: `${p.id}:${day}`,
          title: `No daily report by 7 pm: ${p.code} ${p.name}, ${dateText(day)}`,
          link: '/dpr',
          projectId: p.id,
          since,
        });
      }
    }
    return items;
  },
};

/**
 * Stage demands (posted sales invoices of a booking stage) past their due date with money
 * still unpaid, timed from the start of the day after the due date. Office only: the
 * notification scope keeps these from supervisors.
 */
const demandOverdue: EscalationSource = {
  label: 'Client demand past due',
  async list(db, _rule, now) {
    const rows = await db
      .select({ invoiceId: salesInvoices.id, docNo: salesInvoices.docNo, stage: bookingStages.name, dueDate: bookingStages.dueDate, bookingId: bookings.id, bookingNo: bookings.bookingNo, projectId: bookings.projectId, client: parties.name })
      .from(bookingStages)
      .innerJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
      .innerJoin(bookings, eq(bookings.id, bookingStages.bookingId))
      .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
      .where(and(eq(salesInvoices.status, 'posted'), isNotNull(bookingStages.dueDate), lt(bookingStages.dueDate, todayIst(now))));
    // Pass 12, 4.10: a works booking's posted running and final bills, due from their invoice date as the booking's demands read them.
    const bills = await db
      .select({ invoiceId: salesInvoices.id, docNo: salesInvoices.docNo, kind: worksBills.kind, billNo: worksBills.billNo, invoiceDate: salesInvoices.invoiceDate, bookingId: bookings.id, bookingNo: bookings.bookingNo, projectId: bookings.projectId, client: parties.name })
      .from(worksBills)
      .innerJoin(salesInvoices, eq(salesInvoices.id, worksBills.salesInvoiceId))
      .innerJoin(bookings, eq(bookings.id, worksBills.bookingId))
      .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
      .where(and(eq(salesInvoices.status, 'posted'), ne(bookings.stage, 'cancelled'), lt(salesInvoices.invoiceDate, todayIst(now))));
    if (rows.length === 0 && bills.length === 0) return [];
    const unpaid = new Map((await openInvoices(db)).filter((o) => o.outstandingPaise > 0).map((o) => [o.id, o.outstandingPaise]));
    const billItems = bills
      .filter((r) => unpaid.has(r.invoiceId))
      .map((r) => ({
        entityType: 'sales_invoice',
        entityId: r.invoiceId,
        title: `Client demand past due: ${r.client}, ${r.kind === 'final' ? 'Final bill' : `Running bill ${r.billNo}`} of ${r.bookingNo} (${r.docNo}), ${rupeesText(unpaid.get(r.invoiceId)!)} unpaid, due ${dateText(r.invoiceDate)}`,
        link: `/bookings/${r.bookingId}`,
        projectId: r.projectId,
        since: startOfIstDay(minusDays(r.invoiceDate, -1)),
      }));
    return rows
      .filter((r) => unpaid.has(r.invoiceId))
      .map((r) => ({
        entityType: 'sales_invoice',
        entityId: r.invoiceId,
        title: `Client demand past due: ${r.client}, ${r.stage} stage of ${r.bookingNo} (${r.docNo}), ${rupeesText(unpaid.get(r.invoiceId)!)} unpaid, due ${dateText(r.dueDate)}`,
        link: `/bookings/${r.bookingId}`,
        projectId: r.projectId,
        since: startOfIstDay(minusDays(r.dueDate!, -1)),
      }))
      .concat(billItems);
  },
};

/** The escalation sources for silent sites and overdue client demands; `escalations.ts` registers them. */
export function siteAndMoneySources(): Record<string, EscalationSource> {
  return { dpr_missing: dprMissing, demand_overdue: demandOverdue };
}
