import { and, asc, between, eq, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { BUDGET_HEADS, DOC_TYPES, fyOf, fyRange, type BudgetHead, type DocStatus } from '@aghora/shared';
import { getDocType, isRegisteredDocType, mayRead, todayIst } from '../approvals/workflow.js';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { projectBudgets } from '../db/schema/analytics.js';
import { bankStatementLines } from '../db/schema/bank.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { purchaseOrderLines, purchaseOrders, stockMovements } from '../db/schema/procurement.js';
import { parties } from '../db/schema/masters.js';
import { docLabel } from '../alerts/notifications.js';
import { gstMonthSummary } from '../gst/routes.js';
import { daysBetween, openBills, openInvoices, plusDays } from './outstanding.js';

const net = sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number);

/** Which budget head an account's postings count under (project-tagged lines only). */
export function headOf(code: string): BudgetHead | null {
  if (code === '5100') return 'material';
  if (code === '5200') return 'labour';
  if (code === '5300') return 'subcontract';
  if (code === '5400' || /^12\d\d$/.test(code)) return 'assets';
  if (/^5\d{3}$/.test(code)) return 'other';
  return null;
}

/**
 * Budget against actual cost per project and head, project to date (up to `to`). Material is
 * 5100 less the value of stock written off as wastage, which is its own head; assets are tool
 * and machinery hire (5400) plus fixed assets bought for the project (12xx).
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
  const wastage = await db
    .select({ projectId: stockMovements.projectId, value: sql<number>`coalesce(-sum(${stockMovements.valuePaise}), 0)::bigint`.mapWith(Number) })
    .from(stockMovements)
    .where(and(inArray(stockMovements.projectId, ids), eq(stockMovements.type, 'WASTAGE'), lte(stockMovements.date, f.to)))
    .groupBy(stockMovements.projectId);
  const budgets = await db.select().from(projectBudgets).where(inArray(projectBudgets.projectId, ids));
  return list.map((p) => {
    const actual: Record<BudgetHead, number> = { material: 0, labour: 0, subcontract: 0, assets: 0, wastage: 0, other: 0 };
    let revenue = 0;
    for (const l of lines.filter((x) => x.projectId === p.id)) {
      if (l.code === '4100') revenue += -l.net;
      const h = headOf(l.code);
      if (h) actual[h] += l.net;
    }
    const w = wastage.find((x) => x.projectId === p.id)?.value ?? 0;
    actual.wastage = w;
    actual.material = Math.max(0, actual.material - w);
    const budget = new Map(budgets.filter((b) => b.projectId === p.id).map((b) => [b.head as BudgetHead, b.amountPaise]));
    const heads = BUDGET_HEADS.map((head) => ({ head, budgetPaise: budget.get(head) ?? 0, actualPaise: actual[head] }));
    const updated = budgets.filter((b) => b.projectId === p.id).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
    return {
      projectId: p.id,
      projectCode: p.code,
      projectName: p.name,
      status: p.status,
      heads,
      budgetPaise: heads.reduce((s, h) => s + h.budgetPaise, 0),
      actualPaise: heads.reduce((s, h) => s + h.actualPaise, 0),
      revenuePaise: revenue,
      hasBudget: budget.size > 0,
      budgetUpdatedAt: updated?.updatedAt ?? null,
    };
  });
}

/** Money into and out of cash and bank ledgers per month (contra transfers left out). */
export async function cashFlowByMonth(db: DbOrTx, f: { from: string; to: string; projectId?: string }) {
  const rows = await db
    .select({
      month: sql<string>`to_char(${journalEntries.date}, 'YYYY-MM')`,
      inflow: sql<number>`coalesce(sum(${journalLines.debitPaise}), 0)::bigint`.mapWith(Number),
      outflow: sql<number>`coalesce(sum(${journalLines.creditPaise}), 0)::bigint`.mapWith(Number),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(
      and(
        eq(accounts.isCashBank, true),
        between(journalEntries.date, f.from, f.to),
        ne(journalEntries.sourceType, 'contra_voucher'),
        f.projectId ? sql`exists (select 1 from journal_lines pl where pl.entry_id = ${journalEntries.id} and pl.project_id = ${f.projectId})` : undefined,
      ),
    )
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  // Every month in the range, zero-filled.
  const months: string[] = [];
  for (let m = f.from.slice(0, 7); m <= f.to.slice(0, 7); ) {
    months.push(m);
    const [y, mm] = m.split('-').map(Number) as [number, number];
    m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
  }
  const by = new Map(rows.map((r) => [r.month, r]));
  const out = months.map((month) => {
    const r = by.get(month);
    return { month, inflowPaise: r?.inflow ?? 0, outflowPaise: r?.outflow ?? 0, netPaise: (r?.inflow ?? 0) - (r?.outflow ?? 0) };
  });
  return {
    months: out,
    inflowPaise: out.reduce((s, m) => s + m.inflowPaise, 0),
    outflowPaise: out.reduce((s, m) => s + m.outflowPaise, 0),
  };
}

/**
 * A 12-week cash forecast from what is known: opening cash and bank, unpaid sales invoices
 * (receipts) and unpaid purchase bills (payments) on their due dates, wages payable now, and
 * issued purchase orders' undelivered value on the expected date plus the vendor's credit
 * days. Anything already overdue falls in the first week.
 */
export async function cashForecast(db: DbOrTx, f: { today: string; projectId?: string }) {
  const [cash] = await db
    .select({ net })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.isCashBank, true), eq(accounts.isGroup, false)));
  const [wages] = await db
    .select({ net })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.systemKey, '2120'), f.projectId ? eq(journalLines.projectId, f.projectId) : undefined));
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
      remaining: sql<number>`coalesce((select sum(round(greatest(l.qty - l.received_qty, 0) * l.rate_paise * (10000 + l.gst_bps) / 10000.0)) from ${purchaseOrderLines} l where l.po_id = ${purchaseOrders.id}), 0)::bigint`.mapWith(Number),
    })
    .from(purchaseOrders)
    .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrders.status, 'posted'), inArray(purchaseOrders.receiptStatus, ['open', 'partial']), f.projectId ? eq(purchaseOrders.projectId, f.projectId) : undefined));

  type Flow = { kind: 'receipt' | 'payment'; source: string; ref: string; party: string; due: string; paise: number; link: string | null };
  const flows: Flow[] = [
    ...invoices.map((i) => ({ kind: 'receipt' as const, source: 'Sales invoice', ref: i.docNo ?? '', party: i.partyName, due: i.dueDate, paise: i.outstandingPaise, link: `/invoices/${i.id}` })),
    ...bills.map((b) => ({ kind: 'payment' as const, source: 'Purchase bill', ref: b.docNo ?? '', party: b.partyName, due: b.dueDate, paise: b.outstandingPaise, link: `/bills/${b.id}` })),
    ...poRows
      .filter((p) => p.remaining > 0)
      .map((p) => ({
        kind: 'payment' as const,
        source: 'Purchase order (to be delivered)',
        ref: p.docNo ?? '',
        party: p.vendorName,
        due: plusDays(p.expectedDate ?? plusDays(p.poDate, 7), p.creditDays ?? 0),
        paise: p.remaining,
        link: `/purchase-orders/${p.id}`,
      })),
  ];
  const wagesDue = Math.max(0, -(wages?.net ?? 0));
  if (wagesDue > 0) flows.push({ kind: 'payment', source: 'Wages payable', ref: '2120', party: 'Labour', due: f.today, paise: wagesDue, link: '/labour/balances' });

  const weeks = Array.from({ length: 12 }, (_, i) => ({ weekStart: plusDays(f.today, i * 7), receiptsPaise: 0, paymentsPaise: 0, closingPaise: 0 }));
  let later = { receiptsPaise: 0, paymentsPaise: 0 };
  for (const fl of flows) {
    const idx = Math.max(0, Math.floor(daysBetween(f.today, fl.due) / 7));
    const bucket = idx < 12 ? weeks[idx]! : later;
    if (fl.kind === 'receipt') bucket.receiptsPaise += fl.paise;
    else bucket.paymentsPaise += fl.paise;
  }
  let running = cash?.net ?? 0;
  for (const w of weeks) {
    running += w.receiptsPaise - w.paymentsPaise;
    w.closingPaise = running;
  }
  const overdue = (k: Flow['kind']) => flows.filter((x) => x.kind === k && x.due < f.today).reduce((s, x) => s + x.paise, 0);
  return {
    openingPaise: cash?.net ?? 0,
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
export async function governance(db: DbOrTx, today: string) {
  const [esc] = await db
    .select({
      open: sql<number>`count(*)::int`,
      l1: sql<number>`(count(*) filter (where ${escalationTickets.level} = 1))::int`,
      l2: sql<number>`(count(*) filter (where ${escalationTickets.level} = 2))::int`,
      l3: sql<number>`(count(*) filter (where ${escalationTickets.level} = 3))::int`,
    })
    .from(escalationTickets)
    .where(eq(escalationTickets.status, 'open'));
  const [docs] = await db
    .select({
      expiringSoon: sql<number>`(count(*) filter (where ${dmsDocuments.expiryDate} between ${today}::date and ${plusDays(today, 30)}::date))::int`,
      expired: sql<number>`(count(*) filter (where ${dmsDocuments.expiryDate} < ${today}::date))::int`,
    })
    .from(dmsDocuments)
    .where(and(sql`${dmsDocuments.archivedAt} is null`, isNotNull(dmsDocuments.expiryDate)));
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

/** Everything the Analytics page shows, for a period and optionally one project. */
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
  const today = todayIst();
  const to = q.to ?? today;
  const from = q.from ?? fyRange(fyOf(to)).from;
  const [cashflow, forecast, budgets, approvals, gov, gst] = await Promise.all([
    cashFlowByMonth(db, { from, to, projectId: q.projectId }),
    cashForecast(db, { today, projectId: q.projectId }),
    budgetVsActual(db, { projectId: q.projectId, to }),
    pendingApprovals(db, user, today),
    governance(db, today),
    gstMonthSummary(db as never, q.gstPeriod ?? gstReturnMonth(to, today)),
  ]);
  return { from, to, projectId: q.projectId ?? null, today, cashflow, forecast, budgets, approvals, governance: gov, gst };
}
