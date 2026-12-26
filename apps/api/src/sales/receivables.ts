import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ageReceivables, AGING_BUCKETS, CLIENT_ADVANCES_ACCOUNT, CLIENT_DEBTORS_ACCOUNT, clientReminderText, dateSchema, ERROR_MESSAGES, type AgingBucket, type LedgerMove } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { openInvoices } from '../analytics/outstanding.js';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { bookingExtras, bookings, bookingStages, worksBills } from '../db/schema/sales.js';
import { salesInvoices } from '../db/schema/bills.js';
import { DomainError } from '../errors.js';
import { beforeErpOf, type BeforeErpRow } from './beforeErp.js';
import { notFound, officeOnly } from './common.js';

const query = z.object({ asOf: dateSchema.optional() });

export interface ClientAging extends Record<AgingBucket, number> {
  partyId: string;
  name: string;
  phone: string | null;
  totalPaise: number;
  /** Receipts not yet matched to a demand (credit balance on the debtor ledger). */
  unappliedPaise: number;
  /** Token / advance held on 2160 for the client. */
  advancePaise: number;
  oldestDate: string | null;
  bookingNos: string[];
  /** Pass 8, 2.4: the client's oldest booking with an overdue demand, for Remind on WhatsApp. */
  remindBookingId: string | null;
}

/**
 * Receivables aging from the ledger: each client's debits and credits on 1130 (Sundry Debtors)
 * up to `asOf`, settled first-in-first-out, open items bucketed by age (0-30, 31-60, 61-90,
 * 90+ days); with the advance held on 2160. Clients with nothing open and no advance are left out.
 */
export async function receivablesAging(db: DbOrTx, asOf = todayIst()) {
  const debtors = await systemAccount(db, CLIENT_DEBTORS_ACCOUNT);
  const advances = await systemAccount(db, CLIENT_ADVANCES_ACCOUNT);
  const rows = await db
    .select({ accountId: journalLines.accountId, partyId: journalLines.partyId, date: journalEntries.date, debitPaise: journalLines.debitPaise, creditPaise: journalLines.creditPaise })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(inArray(journalLines.accountId, [debtors.id, advances.id]), sql`${journalLines.partyId} is not null`, sql`${journalEntries.date} <= ${asOf}`));
  const moves = new Map<string, LedgerMove[]>();
  const advance = new Map<string, number>();
  for (const r of rows) {
    if (r.accountId === debtors.id) {
      const list = moves.get(r.partyId!) ?? [];
      list.push({ date: r.date, debitPaise: r.debitPaise, creditPaise: r.creditPaise });
      moves.set(r.partyId!, list);
    } else {
      advance.set(r.partyId!, (advance.get(r.partyId!) ?? 0) + r.creditPaise - r.debitPaise);
    }
  }
  const ids = [...new Set([...moves.keys(), ...advance.keys()])];
  const people = ids.length ? await db.select({ id: parties.id, name: parties.name, phone: parties.phone }).from(parties).where(inArray(parties.id, ids)) : [];
  const sales = ids.length
    ? await db.select({ partyId: bookings.clientPartyId, bookingNo: bookings.bookingNo }).from(bookings).where(and(inArray(bookings.clientPartyId, ids), ne(bookings.stage, 'cancelled')))
    : [];
  const overdue = await overdueBookings(db, asOf);
  const clients: ClientAging[] = people
    .map((p) => {
      const aged = ageReceivables(moves.get(p.id) ?? [], asOf);
      return {
        partyId: p.id,
        name: p.name,
        phone: p.phone,
        ...aged,
        advancePaise: advance.get(p.id) ?? 0,
        bookingNos: sales.filter((s) => s.partyId === p.id).map((s) => s.bookingNo),
        remindBookingId: overdue.get(p.id) ?? null,
      };
    })
    .filter((c) => c.totalPaise > 0 || c.unappliedPaise > 0 || c.advancePaise > 0)
    .sort((a, b) => b.d90_plus - a.d90_plus || b.totalPaise - a.totalPaise || a.name.localeCompare(b.name));
  const totals = Object.fromEntries(AGING_BUCKETS.map((k) => [k, clients.reduce((s, c) => s + c[k], 0)])) as Record<AgingBucket, number>;
  return {
    asOf,
    clients,
    totals: {
      ...totals,
      totalPaise: clients.reduce((s, c) => s + c.totalPaise, 0),
      unappliedPaise: clients.reduce((s, c) => s + c.unappliedPaise, 0),
      advancePaise: clients.reduce((s, c) => s + c.advancePaise, 0),
    },
  };
}

export interface DemandPayment {
  /** Pass 12, 2.2: 'bill' for a works booking's running or final bill. */
  kind: 'stage' | 'extra' | 'bill';
  /** How the client knows it: "Plinth", or "Extra 1: Puja room". */
  name: string;
  /** The reminder's words: "stage Plinth", or "extra 1 (Puja room)". */
  label: string;
  /** The demand with GST (the posted invoice); the stage's own amount before a demand. */
  amountPaise: number;
  invoiceId: string | null;
  invoiceNo: string | null;
  demandedOn: string | null;
  dueDate: string | null;
  /** Still unpaid on the invoice, by first-in-first-out allocation of the client's receipts. */
  outstandingPaise: number;
  paid: boolean;
  overdue: boolean;
  /** Pass 11, 2.3: the stage was demanded before the ERP (its old number and date); counted once the opening posts. */
  beforeErp?: { docNo: string; date: string; receivedPaise: number; posted: boolean } | null;
}

/**
 * Pass 8, 2.4: each demand of a booking (stages, then agreed extras) and whether it is paid. A
 * demand is paid when the first-in-first-out allocation of the client's receipts on the project
 * covers its posted invoice (`openInvoices`). It is overdue when unpaid after its due date (the
 * stage's, or the invoice date without one). The balance due today is what is unpaid of demands
 * due by today.
 */
export async function bookingDemandPayments(db: DbOrTx, bookingId: string, today = todayIst()) {
  const [b] = await db
    .select({ id: bookings.id, bookingNo: bookings.bookingNo, projectId: bookings.projectId, clientPartyId: bookings.clientPartyId, clientName: parties.name, phone: parties.phone })
    .from(bookings)
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .where(eq(bookings.id, bookingId));
  if (!b) throw notFound('Booking');
  const open = new Map((await openInvoices(db, b.projectId)).filter((d) => d.partyId === b.clientPartyId).map((d) => [d.id, d.outstandingPaise]));
  const stages = await db
    .select({ id: bookingStages.id, lineNo: bookingStages.lineNo, name: bookingStages.name, amountPaise: bookingStages.amountPaise, dueDate: bookingStages.dueDate, invoiceId: salesInvoices.id, invoiceNo: salesInvoices.docNo, status: salesInvoices.status, invoiceDate: salesInvoices.invoiceDate, totalPaise: salesInvoices.totalPaise })
    .from(bookingStages)
    .leftJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
    .where(eq(bookingStages.bookingId, bookingId))
    .orderBy(bookingStages.lineNo);
  const extras = await db
    .select({ extraNo: bookingExtras.extraNo, description: bookingExtras.description, amountPaise: bookingExtras.amountPaise, dueDate: bookingExtras.dueDate, invoiceId: salesInvoices.id, invoiceNo: salesInvoices.docNo, status: salesInvoices.status, invoiceDate: salesInvoices.invoiceDate, totalPaise: salesInvoices.totalPaise })
    .from(bookingExtras)
    .leftJoin(salesInvoices, eq(salesInvoices.id, bookingExtras.salesInvoiceId))
    .where(and(eq(bookingExtras.bookingId, bookingId), eq(bookingExtras.status, 'agreed')))
    .orderBy(bookingExtras.extraNo);
  // Pass 12, 2.2: a works booking's running and final bills, while their invoices stand.
  const bills = await db
    .select({ billNo: worksBills.billNo, kind: worksBills.kind, taxablePaise: worksBills.taxablePaise, invoiceId: salesInvoices.id, invoiceNo: salesInvoices.docNo, status: salesInvoices.status, invoiceDate: salesInvoices.invoiceDate, totalPaise: salesInvoices.totalPaise })
    .from(worksBills)
    .innerJoin(salesInvoices, eq(salesInvoices.id, worksBills.salesInvoiceId))
    .where(and(eq(worksBills.bookingId, bookingId), ne(salesInvoices.status, 'cancelled')))
    .orderBy(worksBills.billNo);
  const row = (kind: DemandPayment['kind'], name: string, label: string, own: number, inv: { invoiceId: string | null; invoiceNo: string | null; status: string | null; invoiceDate: string | null; totalPaise: number | null }, due: string | null): DemandPayment => {
    const posted = inv.status === 'posted';
    const dueDate = posted ? (due ?? inv.invoiceDate) : null;
    const outstandingPaise = posted ? (open.get(inv.invoiceId!) ?? 0) : 0;
    return {
      kind, name, label,
      amountPaise: posted ? inv.totalPaise! : own,
      invoiceId: posted ? inv.invoiceId : null,
      invoiceNo: posted ? inv.invoiceNo : null,
      demandedOn: posted ? inv.invoiceDate : null,
      dueDate,
      outstandingPaise,
      paid: posted && outstandingPaise === 0,
      overdue: posted && outstandingPaise > 0 && !!dueDate && dueDate < today,
    };
  };
  // Pass 11, 2.3: a stage demanded before the ERP is an old due from its own date (its unpaid part is an opening row).
  const before = (await beforeErpOf(db, bookingId)).stages;
  const oldDue = (s: (typeof stages)[number], e: BeforeErpRow): DemandPayment => {
    const outstandingPaise = e.posted ? (open.get(e.rowId) ?? 0) : 0;
    return {
      kind: 'stage', name: s.name, label: `stage ${s.name}`, amountPaise: e.demandedPaise, invoiceId: null, invoiceNo: e.docNo,
      demandedOn: e.date, dueDate: e.date, outstandingPaise, paid: e.posted && outstandingPaise === 0, overdue: outstandingPaise > 0 && e.date < today,
      beforeErp: { docNo: e.docNo, date: e.date, receivedPaise: e.receivedPaise, posted: e.posted },
    };
  };
  const rows = [
    ...stages.map((s) => (before.has(s.id) ? oldDue(s, before.get(s.id)!) : row('stage', s.name, `stage ${s.name}`, s.amountPaise, s, s.dueDate))),
    ...extras.map((e) => row('extra', `Extra ${e.extraNo}: ${e.description}`, `extra ${e.extraNo} (${e.description})`, e.amountPaise, e, e.dueDate)),
    ...bills.map((x) => (x.kind === 'final' ? row('bill', 'Final bill', 'the final bill', x.taxablePaise, x, null) : row('bill', `Running bill ${x.billNo}`, `running bill ${x.billNo}`, x.taxablePaise, x, null))),
  ];
  const balanceDuePaise = rows.filter((r) => r.dueDate && r.dueDate <= today).reduce((s, r) => s + r.outstandingPaise, 0);
  return { booking: { id: b.id, bookingNo: b.bookingNo, clientName: b.clientName, phone: b.phone }, asOf: today, rows, balanceDuePaise };
}

/** Each client's oldest booking (by booking date) with an overdue demand. */
async function overdueBookings(db: DbOrTx, today: string): Promise<Map<string, string>> {
  const candidates = await db.execute<{ id: string; client: string }>(sql`
    select distinct b.id, b.client_party_id as client, b.booking_date, b.created_at from bookings b
    where b.stage <> 'cancelled' and exists (
      select 1 from sales_invoices si where si.status = 'posted' and si.id in (
        select s.sales_invoice_id from booking_stages s where s.booking_id = b.id and coalesce(s.due_date, si.invoice_date) < ${today}
        union all select e.sales_invoice_id from booking_extras e where e.booking_id = b.id and coalesce(e.due_date, si.invoice_date) < ${today}
        union all select wb.sales_invoice_id from works_bills wb where wb.booking_id = b.id and si.invoice_date < ${today}))
    order by b.booking_date, b.created_at`);
  const out = new Map<string, string>();
  for (const c of candidates.rows) {
    if (out.has(c.client)) continue;
    if ((await bookingDemandPayments(db, c.id, today)).rows.some((r) => r.overdue)) out.set(c.client, c.id);
  }
  return out;
}

export async function receivableRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/sales/receivables', { preHandler: officeOnly(app) }, async (req) => receivablesAging(app.db, query.parse(req.query).asOf));

  const idParams = z.object({ id: z.string().uuid() });
  app.get('/api/bookings/:id/stage-payments', { preHandler: officeOnly(app) }, async (req) => bookingDemandPayments(app.db, idParams.parse(req.params).id));

  /** Pass 8, 2.4: the WhatsApp reminder of this booking's overdue demands; its own client's figures only. */
  app.get('/api/bookings/:id/reminder-text', { preHandler: officeOnly(app) }, async (req) => {
    const p = await bookingDemandPayments(app.db, idParams.parse(req.params).id);
    const items = p.rows.filter((r) => r.overdue).map((r) => ({ label: r.label, amountPaise: r.amountPaise, dueDate: r.dueDate! }));
    if (items.length === 0) throw new DomainError('NOTHING_OVERDUE', 409, ERROR_MESSAGES.NOTHING_OVERDUE);
    return { text: clientReminderText({ clientName: p.booking.clientName, items, balancePaise: p.balanceDuePaise }), phone: p.booking.phone };
  });
}
