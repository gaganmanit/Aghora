import { documentScope, ticketScope } from '../dms/visibility.js';
import { and, asc, eq, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { BUDGET_HEADS, DOC_TYPES, type BudgetHead, type DocStatus } from '@aghora/shared';
import { getDocType, isRegisteredDocType, mayRead, todayIst } from '../approvals/workflow.js';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { projectBudgets } from '../db/schema/analytics.js';
import { bankStatementLines } from '../db/schema/bank.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { deliveryValuePaise } from '../procurement/deliveryValue.js';
import { purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { raBills, workOrders } from '../db/schema/contracts.js';
import { bookingExtras, bookingReceipts, bookings } from '../db/schema/sales.js';
import { voucherLines, vouchers } from '../db/schema/vouchers.js';
import { parties } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { docLabel } from '../alerts/notifications.js';
import { gstMonthSummary } from '../gst/routes.js';
import { daysBetween, openBills, openInvoices, plusDays } from './outstanding.js';
import { addCash, datedCash, wageEstimates } from './cashLedger.js';

const net = sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number);

/** Which budget head an account's postings count under (project-tagged lines only). */
export function headOf(code: string): BudgetHead | null {
  if (code === '5100') return 'material';
  if (code === '5610') return 'wastage';
  if (code === '5200') return 'labour';
  if (code === '5300') return 'subcontract';
  if (code === '5400' || /^12\d\d$/.test(code)) return 'assets';
  if (/^5\d{3}$/.test(code)) return 'other';
  return null;
}

/**
 * Budget against net ledger cost per project and head, project to date (up to `to`).
 * Material consumption and price credits stay on 5100; posted wastage on 5610 is its own
 * head. Stock movements do not add another expense. Credits and reversals keep their signs;
 * assets include tool/machinery hire (5400) and fixed assets bought for the project (12xx).
 */
export async function budgetVsActual(db: DbOrTx, f: { projectId?: string; to: string; projectIds?: string[] }) {
  const list = await db
    .select({ id: projects.id, code: projects.code, name: projects.name, status: projects.status })
    .from(projects)
    .where(and(f.projectId ? eq(projects.id, f.projectId) : undefined, f.projectIds ? inArray(projects.id, f.projectIds) : undefined))
    .orderBy(asc(projects.code));
  if (list.length === 0) return [];
  const ids = list.map((p) => p.id);
  const lines = await db
    .select({ projectId: journalLines.projectId, code: accounts.code, net })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(inArray(journalLines.projectId, ids), lte(journalEntries.date, f.to), sql`(${accounts.code} like '5%' or ${accounts.code} like '12%' or ${accounts.code} = '4100')`))
    .groupBy(journalLines.projectId, accounts.code);
  const budgets = await db.select().from(projectBudgets).where(inArray(projectBudgets.projectId, ids));
  // Committed (Pass 7): what issued orders still owe, before GST. Material: the undelivered
  // quantity of each posted purchase order line that is not short-closed. Subcontract: an open
  // issued work order's value less the gross of its posted running bills.
  const material = await db
    .select({ projectId: purchaseOrders.projectId, paise: sql<string>`coalesce(sum(round(greatest(${purchaseOrderLines.qty} - ${purchaseOrderLines.receivedQty}, 0) * ${purchaseOrderLines.ratePaise})), 0)::text` })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .where(and(inArray(purchaseOrders.projectId, ids), eq(purchaseOrders.status, 'posted'), sql`${purchaseOrders.receiptStatus} <> 'short_closed'`))
    .groupBy(purchaseOrders.projectId);
  const billed = sql`coalesce((select sum(${raBills.grossPaise}) from ${raBills} where ${raBills.workOrderId} = ${workOrders.id} and ${raBills.status} = 'posted'), 0)`;
  const subcontract = await db
    .select({ projectId: workOrders.projectId, paise: sql<string>`coalesce(sum(greatest(${workOrders.valuePaise} - ${billed}, 0)), 0)::text` })
    .from(workOrders)
    .where(and(inArray(workOrders.projectId, ids), eq(workOrders.status, 'posted'), eq(workOrders.workStatus, 'open')))
    .groupBy(workOrders.projectId);
  const contracts = await db
    .select({ projectId: bookings.projectId, paise: sql<string>`sum(${bookings.agreementValuePaise})::text` })
    .from(bookings)
    .where(and(inArray(bookings.projectId, ids), sql`${bookings.stage} <> 'cancelled'`))
    .groupBy(bookings.projectId);
  // Pass 8, 4.7: extras the client agreed after the agreement (2.1) add to the contract value.
  const extras = await db
    .select({ projectId: bookings.projectId, paise: sql<string>`sum(${bookingExtras.amountPaise})::text` })
    .from(bookingExtras)
    .innerJoin(bookings, eq(bookings.id, bookingExtras.bookingId))
    .where(and(inArray(bookings.projectId, ids), sql`${bookings.stage} <> 'cancelled'`, eq(bookingExtras.status, 'agreed')))
    .groupBy(bookings.projectId);
  const cash = await clientMoney(db, ids, f.to);
  const byProject = (rows: Array<{ projectId: string; paise: string }>) => new Map(rows.map((r) => [r.projectId, Number(r.paise)]));
  const [materialBy, subcontractBy, contractBy, extrasBy] = [byProject(material), byProject(subcontract), byProject(contracts), byProject(extras)];
  return list.map((p) => {
    const actual: Record<BudgetHead, number> = { material: 0, labour: 0, subcontract: 0, assets: 0, wastage: 0, other: 0 };
    let revenue = 0;
    for (const l of lines.filter((x) => x.projectId === p.id)) {
      if (l.code === '4100') revenue += -l.net;
      // The wastage journal already records this cost; classify it exactly once.
      const h = headOf(l.code);
      if (h) actual[h] += l.net;
    }
    const budget = new Map(budgets.filter((b) => b.projectId === p.id).map((b) => [b.head as BudgetHead, b.amountPaise]));
    const committedMaterialPaise = materialBy.get(p.id) ?? 0;
    const committedSubcontractPaise = subcontractBy.get(p.id) ?? 0;
    const committed: Partial<Record<BudgetHead, number>> = { material: committedMaterialPaise, subcontract: committedSubcontractPaise };
    const heads = BUDGET_HEADS.map((head) => ({ head, budgetPaise: budget.get(head) ?? 0, actualPaise: actual[head], committedPaise: committed[head] ?? 0 }));
    const updated = budgets.filter((b) => b.projectId === p.id).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
    const actualPaise = heads.reduce((s, h) => s + h.actualPaise, 0);
    const projectedCostPaise = actualPaise + committedMaterialPaise + committedSubcontractPaise;
    const extrasAgreedPaise = extrasBy.get(p.id) ?? 0;
    const contractValuePaise = contractBy.has(p.id) ? contractBy.get(p.id)! + extrasAgreedPaise : null;
    const clientReceivedPaise = (cash.received.get(p.id) ?? 0) - (cash.refunded.get(p.id) ?? 0);
    const paidOutPaise = cash.paidOut.get(p.id) ?? 0;
    return {
      projectId: p.id,
      projectCode: p.code,
      projectName: p.name,
      status: p.status,
      heads,
      budgetPaise: heads.reduce((s, h) => s + h.budgetPaise, 0),
      actualPaise,
      committedMaterialPaise,
      committedSubcontractPaise,
      projectedCostPaise,
      /** Agreement value of the project's live bookings plus agreed extras; null when there is none. */
      contractValuePaise,
      extrasAgreedPaise,
      /** Pass 8, 4.7: client money in (posted booking receipts, less refunds) against money paid out for the site. */
      clientReceivedPaise,
      paidOutPaise,
      cashPositionPaise: clientReceivedPaise - paidOutPaise,
      expectedMarginPaise: contractValuePaise === null ? null : contractValuePaise - projectedCostPaise,
      revenuePaise: revenue,
      hasBudget: budget.size > 0,
      budgetUpdatedAt: updated?.updatedAt ?? null,
    };
  });
}

/**
 * Pass 8, 4.7 (research AN2), per project up to `to`:
 * - received: posted booking receipts (token and payment, gross of the client's TDS);
 * - refunded: posted payment vouchers' debits to a client account (1130, 2160) on the project;
 * - paid out: cash and bank movement on every entry that carries a line for the project, net of
 *   its reversal, shared by the project's part of the entry's other lines (M-12). Contra
 *   transfers and client-money entries (receipts, refunds) are left out.
 *   Overheads without a project are not counted.
 */
async function clientMoney(db: DbOrTx, ids: string[], to: string) {
  const received = await db
    .select({ projectId: bookings.projectId, paise: sql<string>`coalesce(sum(${bookingReceipts.amountPaise}), 0)::text` })
    .from(bookingReceipts)
    .innerJoin(bookings, eq(bookings.id, bookingReceipts.bookingId))
    .innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
    .where(and(inArray(bookings.projectId, ids), inArray(bookingReceipts.kind, ['token', 'payment']), eq(vouchers.status, 'posted'), lte(vouchers.date, to)))
    .groupBy(bookings.projectId);
  const refundProject = sql<string>`coalesce(${voucherLines.projectId}, ${vouchers.projectId})`;
  const refunded = await db
    .select({ projectId: refundProject, paise: sql<string>`coalesce(sum(${voucherLines.debitPaise}), 0)::text` })
    .from(voucherLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
    .innerJoin(accounts, eq(accounts.id, voucherLines.accountId))
    .where(and(eq(vouchers.type, 'payment'), eq(vouchers.status, 'posted'), lte(vouchers.date, to), sql`${accounts.controlPartyType} ~ '(^|,)client(,|$)'`, sql`${refundProject} in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`))
    .groupBy(refundProject);
  // Review M-12: an entry's cash is shared among the projects by their part of its other lines,
  // so one payment for two sites (or for a site and the office) is not counted in full for each.
  const idList = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const paid = await db.execute<{ project_id: string; paise: string }>(sql`
    with entries as (
      select distinct e.id from journal_entries e join journal_lines t on t.entry_id = e.id
      where t.project_id in (${idList}) and e.date <= ${to}::date and e.source_type <> 'contra_voucher'
        and not exists (select 1 from journal_lines c join accounts ca on ca.id = c.account_id where c.entry_id = e.id and ca.control_party_type ~ '(^|,)client(,|$)')
    ),
    cash as (
      select l.entry_id, sum(l.credit_paise - l.debit_paise)::numeric as paise from journal_lines l
      join accounts a on a.id = l.account_id and a.is_cash_bank and not a.is_group
      where l.entry_id in (select id from entries) group by l.entry_id
    ),
    weights as (
      select l.entry_id, l.project_id, sum(l.debit_paise + l.credit_paise)::numeric as w from journal_lines l
      join accounts a on a.id = l.account_id and not a.is_cash_bank
      where l.entry_id in (select id from entries) group by l.entry_id, l.project_id
    ),
    totals as (select entry_id, sum(w) as total from weights group by entry_id)
    select w.project_id, coalesce(sum(round(c.paise * w.w / t.total)), 0)::bigint::text as paise
    from weights w join totals t on t.entry_id = w.entry_id join cash c on c.entry_id = w.entry_id
    where w.project_id in (${idList}) and t.total > 0
    group by w.project_id`);
  const map = (rows: Array<{ projectId: string; paise: string }>) => new Map(rows.map((r) => [r.projectId, Number(r.paise)]));
  return { received: map(received), refunded: map(refunded), paidOut: map(paid.rows.map((r) => ({ projectId: r.project_id, paise: r.paise }))) };
}

/** Money into and out of cash and bank ledgers per month (contra transfers left out). */
export async function cashFlowByMonth(db: DbOrTx, f: { from: string; to: string; projectId?: string }) {
  const rows = await datedCash(db, f);
  // Every month in the range, zero-filled.
  // Compare month numbers so the boundaries work with leading zeroes and December 9999.
  const monthIndex = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;
  const end = monthIndex(f.to);
  const months: string[] = [];
  for (let index = monthIndex(f.from); index <= end; index++) {
    months.push(`${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`);
  }
  const by = new Map<string, { inflow: number; outflow: number }>();
  for (const row of rows) {
    const month = row.date.slice(0, 7);
    const totals = by.get(month) ?? { inflow: 0, outflow: 0 };
    if (row.paise > 0) totals.inflow = addCash(totals.inflow, row.paise);
    else totals.outflow = addCash(totals.outflow, -row.paise);
    by.set(month, totals);
  }
  const out = months.map((month) => {
    const r = by.get(month);
    return { month, inflowPaise: r?.inflow ?? 0, outflowPaise: r?.outflow ?? 0, netPaise: addCash(r?.inflow ?? 0, -(r?.outflow ?? 0)) };
  });
  return {
    months: out,
    inflowPaise: out.reduce((s, m) => addCash(s, m.inflowPaise), 0),
    outflowPaise: out.reduce((s, m) => addCash(s, m.outflowPaise), 0),
  };
}

/**
 * A 12-week cash forecast from what is known: opening cash and bank, unpaid sales invoices
 * (receipts) and unpaid purchase bills (payments) on their due dates, wages payable now, and
 * issued purchase orders' undelivered value on the expected date plus the vendor's credit
 * days. Known future cash postings are dated separately from residual estimates.
 * Project scope reports attributed movement, not funds owned by that project.
 * Anything already overdue falls in the first week.
 */
export async function cashForecast(db: DbOrTx, f: { today: string; projectId?: string }) {
  if ('$client' in db) return db.transaction((tx) => cashForecastSnapshot(tx, f), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  return cashForecastSnapshot(db, f);
}

async function cashForecastSnapshot(db: DbOrTx, f: { today: string; projectId?: string }) {
  const cash = await datedCash(db, { projectId: f.projectId });
  const openingPaise = cash.filter((c) => c.date <= f.today).reduce((n, c) => addCash(n, c.paise), 0);
  const wages = await wageEstimates(db, f);
  const bills = await openBills(db, f.projectId);
  const invoices = await openInvoices(db, f.projectId);
  const poRows = await db
    .select({
      id: purchaseOrders.id,
      docNo: purchaseOrders.docNo,
      vendorName: parties.name,
      creditDays: parties.creditDays,
      poDate: purchaseOrders.poDate,
      expectedDate: purchaseOrders.expectedDate,
      remaining: deliveryValuePaise,
    })
    .from(purchaseOrders)
    .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrders.status, 'posted'), inArray(purchaseOrders.receiptStatus, ['open', 'partial']), f.projectId ? eq(purchaseOrders.projectId, f.projectId) : undefined));

  type Flow = { basis: 'posted' | 'estimate'; kind: 'receipt' | 'payment'; source: string; ref: string; party: string; due: string; paise: number; link: string | null };
  const flows: Flow[] = [
    ...invoices.map((i) => ({ basis: 'estimate' as const, kind: 'receipt' as const, source: 'Sales invoice', ref: i.docNo ?? '', party: i.partyName, due: i.dueDate, paise: i.outstandingPaise, link: `/invoices/${i.id}` })),
    ...bills.map((b) => ({ basis: 'estimate' as const, kind: 'payment' as const, source: 'Purchase bill', ref: b.docNo ?? '', party: b.partyName, due: b.dueDate, paise: b.outstandingPaise, link: `/bills/${b.id}` })),
    ...poRows
      .filter((p) => p.remaining > 0)
      .map((p) => ({
        basis: 'estimate' as const,
        kind: 'payment' as const,
        source: 'Purchase order (to be delivered)',
        ref: p.docNo ?? '',
        party: p.vendorName,
        due: plusDays(p.expectedDate ?? plusDays(p.poDate, 7), p.creditDays ?? 0),
        paise: p.remaining,
        link: `/purchase-orders/${p.id}`,
      })),
  ];
  for (const wage of wages) flows.push({ basis: 'estimate', kind: 'payment', source: 'Wages payable', ref: '2120', party: 'Labour', due: wage.due, paise: wage.paise, link: '/labour/balances' });
  for (const movement of cash.filter((c) => c.date > f.today && c.paise !== 0)) flows.push({
    basis: 'posted', kind: movement.paise > 0 ? 'receipt' : 'payment',
    source: movement.paise > 0 ? 'Posted cash receipt' : 'Posted cash payment',
    ref: movement.ref, party: '', due: movement.date, paise: Math.abs(movement.paise), link: null,
  });

  const emptyBucket = () => ({ receiptsPaise: 0, paymentsPaise: 0, postedReceiptsPaise: 0, postedPaymentsPaise: 0, estimatedReceiptsPaise: 0, estimatedPaymentsPaise: 0 });
  const weeks = Array.from({ length: 12 }, (_, i) => ({ weekStart: plusDays(f.today, i * 7), ...emptyBucket(), closingPaise: 0 }));
  const later = emptyBucket();
  for (const fl of flows) {
    const idx = Math.max(0, Math.floor(daysBetween(f.today, fl.due) / 7));
    const bucket = idx < 12 ? weeks[idx]! : later;
    if (fl.kind === 'receipt') {
      bucket.receiptsPaise = addCash(bucket.receiptsPaise, fl.paise);
      const key = fl.basis === 'posted' ? 'postedReceiptsPaise' : 'estimatedReceiptsPaise';
      bucket[key] = addCash(bucket[key], fl.paise);
    } else {
      bucket.paymentsPaise = addCash(bucket.paymentsPaise, fl.paise);
      const key = fl.basis === 'posted' ? 'postedPaymentsPaise' : 'estimatedPaymentsPaise';
      bucket[key] = addCash(bucket[key], fl.paise);
    }
  }
  let running = openingPaise;
  for (const w of weeks) {
    running = addCash(addCash(running, w.receiptsPaise), -w.paymentsPaise);
    w.closingPaise = running;
  }
  const overdue = (k: Flow['kind']) => flows.filter((x) => x.kind === k && x.due < f.today).reduce((s, x) => addCash(s, x.paise), 0);
  return {
    asOf: f.today,
    scope: { kind: f.projectId ? 'project' as const : 'company' as const, projectId: f.projectId ?? null },
    openingPaise,
    weeks,
    later,
    overdueReceivablesPaise: overdue('receipt'),
    overduePayablesPaise: overdue('payment'),
    lowestClosingPaise: Math.min(...weeks.map((w) => w.closingPaise)),
    upcoming: flows.filter((x) => x.due <= plusDays(f.today, 30)).sort((a, b) => a.due.localeCompare(b.due) || b.paise - a.paise).slice(0, 15),
  };
}

/** Documents waiting in the workflow (submitted or verified) the user can see, by type. */
export async function pendingApprovals(db: DbOrTx, user: AuthUser, today: string) {
  const byType: Array<{ docType: string; label: string; count: number; valuePaise: number; oldestDays: number }> = [];
  for (const docType of DOC_TYPES) {
    if (!isRegisteredDocType(docType)) continue;
    const def = getDocType(docType);
    const docs = (await def.listByStatus(db, ['submitted', 'verified'] as DocStatus[])).filter((d) => mayRead(def, user, d));
    if (docs.length === 0) continue;
    byType.push({
      docType,
      label: docLabel(docType),
      count: docs.length,
      valuePaise: docs.reduce((s, d) => s + d.amountPaise, 0),
      oldestDays: Math.max(...docs.map((d) => daysBetween(d.date, today))),
    });
  }
  return { count: byType.reduce((s, t) => s + t.count, 0), valuePaise: byType.reduce((s, t) => s + t.valuePaise, 0), byType };
}

/** Open escalations, documents expiring, unreconciled bank lines: the governance strip. */
export async function governance(db: DbOrTx, today: string, userId: string) {
  const [esc] = await db
    .select({
      open: sql<number>`count(*)::int`,
      l1: sql<number>`(count(*) filter (where ${escalationTickets.level} = 1))::int`,
      l2: sql<number>`(count(*) filter (where ${escalationTickets.level} = 2))::int`,
      l3: sql<number>`(count(*) filter (where ${escalationTickets.level} = 3))::int`,
    })
    .from(escalationTickets)
    .where(and(eq(escalationTickets.status, 'open'), ticketScope(userId)));
  const [docs] = await db
    .select({
      expiringSoon: sql<number>`(count(*) filter (where ${dmsDocuments.expiryDate} between ${today}::date and ${plusDays(today, 30)}::date))::int`,
      expired: sql<number>`(count(*) filter (where ${dmsDocuments.expiryDate} < ${today}::date))::int`,
    })
    .from(dmsDocuments)
    .where(and(sql`${dmsDocuments.archivedAt} is null`, isNotNull(dmsDocuments.expiryDate), documentScope(userId)));
  const [bank] = await db
    .select({ lines: sql<number>`count(*)::int`, paise: sql<number>`coalesce(sum(abs(${bankStatementLines.amountPaise})), 0)::bigint`.mapWith(Number) })
    .from(bankStatementLines)
    .where(inArray(bankStatementLines.status, ['unmatched', 'voucher_pending']));
  return {
    escalations: { open: esc?.open ?? 0, byLevel: [esc?.l1 ?? 0, esc?.l2 ?? 0, esc?.l3 ?? 0] },
    documents: { expiringSoon: docs?.expiringSoon ?? 0, expired: docs?.expired ?? 0 },
    bank: { unreconciledLines: bank?.lines ?? 0, unreconciledPaise: bank?.paise ?? 0 },
  };
}

/**
 * The GST return month the page shows: the month the period ends in, except that a month still
 * running (today's) gives way to the month before it, the return actually being prepared and filed.
 */
export function gstReturnMonth(to: string, today: string): string {
  const month = to.slice(0, 7);
  if (month < today.slice(0, 7)) return month;
  const [y, m] = today.slice(0, 7).split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

export async function analytics(db: DbOrTx, user: AuthUser, q: { from?: string; to?: string; projectId?: string; gstPeriod?: string }) {
  if ('$client' in db) return db.transaction((tx) => analyticsSnapshot(tx, user, q), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  return analyticsSnapshot(db, user, q);
}

async function analyticsSnapshot(db: DbOrTx, user: AuthUser, q: { from?: string; to?: string; projectId?: string; gstPeriod?: string }) {
  const today = todayIst();
  const to = q.to ?? today;
  // Do not round-trip through the two-digit financial year on a historical report.
  const startYear = Number(to.slice(0, 4)) - (to.slice(5, 7) < '04' ? 1 : 0);
  const from = q.from ?? `${String(startYear).padStart(4, '0')}-04-01`;
  if (from > to) throw new DomainError('INVALID_DATE_RANGE', 400, 'From must be on or before To.');
  // A snapshot uses one PostgreSQL connection; do not queue concurrent queries on it.
  const cashflow = await cashFlowByMonth(db, { from, to, projectId: q.projectId });
  const forecast = await cashForecast(db, { today, projectId: q.projectId });
  const budgets = await budgetVsActual(db, { projectId: q.projectId, to });
  const approvals = await pendingApprovals(db, user, today);
  const gov = await governance(db, today, user.id);
  const gst = await gstMonthSummary(db, q.gstPeriod ?? gstReturnMonth(to, today));
  return { from, to, projectId: q.projectId ?? null, today, cashflow, forecast, budgets, approvals, governance: gov, gst };
}
