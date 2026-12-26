import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { DOC_TYPES, fyOf, fyRange, type DocStatus, type DocType } from '@aghora/shared';
import { getDocType, isRegisteredDocType, mayRead } from '../approvals/workflow.js';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { projectCost } from '../reports/project-cost.js';
import { parties, projects } from '../db/schema/masters.js';
import { grnLines, grns, indentLines, indents, purchaseOrderLines, purchaseOrders, stockMovements } from '../db/schema/procurement.js';
import { agingBuckets, openBills } from '../analytics/outstanding.js';
import { deliveryValuePaise } from '../procurement/deliveryValue.js';
import { indentAllocationQuantity } from '../procurement/indentAllocation.js';
import { stockBalances } from '../procurement/stock.js';

/** One posted journal entry for the dashboard's recent activity list. */
export interface RecentEntry {
  entryId: string;
  entryNo: string;
  date: string;
  narration: string;
  /** e.g. payment_voucher, purchase_bill, sales_invoice, wage_sheet. */
  sourceType: string;
  sourceId: string | null;
  /** Total of the entry's debit side. */
  amountPaise: number;
  /** This entry reverses another (a cancelled document). */
  reversal: boolean;
}

export interface ProjectCostSummary {
  projectId: string;
  projectCode: string;
  projectName: string;
  costPaise: number;
  revenuePaise: number;
}

/** A document still in the workflow (draft, submitted or verified). */
export interface OpenDoc {
  docType: DocType;
  id: string;
  status: DocStatus;
  date: string;
  amountPaise: number;
  /** Narration or party name. */
  narration: string;
  projectId: string | null;
}

/** Count and value of a set of purchase orders. */
export interface PoFigure {
  count: number;
  valuePaise: number;
}

export interface DeliveryFigure extends PoFigure {
  /** GST-inclusive estimate of goods still to arrive, using the forecast's line rounding. */
  remainingPaise: number;
}

export interface ProcurementSummary {
  /** Issued orders still awaiting delivery (open or partly received), at their order value. */
  openPos: DeliveryFigure;
  /** Of those, expected within the next 7 days (as of `asOf`, inclusive). */
  dueThisWeek: DeliveryFigure;
  /** Of those, expected before `asOf`. */
  overduePos: DeliveryFigure;
  /** Active vendors not (or no longer) physically verified. */
  unverifiedVendors: number;
  /** Indents waiting for approval. */
  pendingIndents: number;
  /** Site stock at cost per project (non-zero), largest first, and the company total. */
  stockByProject: Array<{ projectId: string; projectCode: string; projectName: string; valuePaise: number }>;
  stockValuePaise: number;
  /** The latest posted deliveries, at most 5. */
  recentGrns: Array<{
    id: string;
    docNo: string | null;
    grnDate: string;
    vendorName: string;
    projectCode: string;
    acceptedValuePaise: number;
    hasRejection: boolean;
  }>;
  /** Of the open orders, expected within the next 15 days. */
  dueNext15: DeliveryFigure;
  /** Request-to-receipt pipeline (counts and values per stage). */
  pipeline: {
    requested: number;
    approvedNotOrdered: number;
    awaitingApproval: PoFigure;
    issued: PoFigure;
    partReceived: PoFigure;
    receivedThisFy: PoFigure;
  };
  /** Value of orders issued per month (by order date), the last 6 months up to `asOf`. */
  poValueByMonth: Array<{ month: string; valuePaise: number; count: number }>;
  /** Vendors by value of orders issued this FY: the top 5 of `totalVendors`. */
  topVendors: { totalVendors: number; totalValuePaise: number; top: Array<{ vendorId: string; name: string; valuePaise: number; orders: number; shareBps: number }> };
  /** Deliveries in the last 180 days: on time against the order's expected date, in full, days to deliver. */
  delivery: { deliveries: number; onTimeBps: number | null; closedOrders: number; inFullBps: number | null; avgDaysToDeliver: number | null };
  /** Vendors with late, short or rejected deliveries (the not-on-time-in-full list). */
  vendorExceptions: Array<{ vendorId: string; name: string; orders: number; lateDeliveries: number; overdueOrders: number; rejectedLines: number; orderedValuePaise: number; receivedValuePaise: number }>;
  /** Items at or below their reorder level at a site. */
  lowStock: Array<{ projectId: string; projectCode: string; itemId: string; itemName: string; uom: string; qty: string; reorderLevel: string | null }>;
  lowStockCount: number;
  /** Unpaid purchase bills by age since the bill date, and what falls due soon. */
  payablesAging: Array<{ label: string; paise: number; count: number }>;
  billsDueNext7: PoFigure;
  billsOverdue: PoFigure;
}

export interface DashboardSummary {
  /** The date the balances are taken at. */
  asOf: string;
  /** Financial year of `asOf`, e.g. "26-27", with its first day. */
  fy: string;
  fyFrom: string;
  /** Closing debit balance of every cash and bank ledger. */
  cashBankPaise: number;
  /** Net debit balance of client control ledgers (Sundry Debtors). */
  receivablesPaise: number;
  /** Net credit balance of vendor and contractor control ledgers (Sundry Creditors). */
  payablesPaise: number;
  recent: RecentEntry[];
  /** How many documents the user can see in each open workflow status. */
  openCounts: Record<'draft' | 'submitted' | 'verified', number>;
  /** The newest open documents (any type), at most 5. */
  open: OpenDoc[];
  /** Cost and revenue per project from the start of the FY to `asOf`, biggest cost first. */
  projects: ProjectCostSummary[];
  procurement: ProcurementSummary;
}

/** "2026-12" shifted by n months. */
function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/** Adds days to a YYYY-MM-DD date. */
function plusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Purchase and site-stock figures for the dashboard. */
export async function procurementSummary(db: DbOrTx, asOf: string): Promise<ProcurementSummary> {
  const weekEnd = plusDays(asOf, 6);
  const figure = (where: ReturnType<typeof sql>) =>
    sql<string>`json_build_object('count', count(*) filter (where ${where}), 'valuePaise', coalesce(sum(${purchaseOrders.totalPaise}) filter (where ${where}), 0))`;
  const fifteen = plusDays(asOf, 14);
  // Group once per expected date. Undated orders belong only in the open figure.
  const deliveries = await db.select({
    date: purchaseOrders.expectedDate,
    count: sql<number>`count(*)::int`,
    valuePaise: sql<number>`sum(${purchaseOrders.totalPaise})::bigint`.mapWith(Number),
    remainingPaise: sql<number>`sum(${deliveryValuePaise})::bigint`.mapWith(Number),
  }).from(purchaseOrders)
    .where(and(eq(purchaseOrders.status, 'posted'), inArray(purchaseOrders.receiptStatus, ['open', 'partial'])))
    .groupBy(purchaseOrders.expectedDate);
  const deliveryFigure = (include?: (day: string) => boolean): DeliveryFigure => {
    const total = { count: 0, valuePaise: 0, remainingPaise: 0 };
    for (const row of deliveries) {
      if (include && (!row.date || !include(row.date))) continue;
      total.count += row.count;
      total.valuePaise += row.valuePaise;
      total.remainingPaise += row.remainingPaise;
    }
    return total;
  };
  const fig = (v: unknown): PoFigure => {
    const o = (typeof v === 'string' ? JSON.parse(v) : v) as { count: number; valuePaise: number | string };
    return { count: Number(o.count), valuePaise: Number(o.valuePaise) };
  };
  const [vendors] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(parties)
    .where(and(eq(parties.type, 'vendor'), eq(parties.active, true), sql`${parties.verificationStatus} <> 'verified'`));
  const [pending] = await db.select({ n: sql<number>`count(*)::int` }).from(indents).where(eq(indents.status, 'submitted'));
  const stock = await db
    .select({
      projectId: stockMovements.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      valuePaise: sql<number>`sum(${stockMovements.valuePaise})::bigint`.mapWith(Number),
    })
    .from(stockMovements)
    .innerJoin(projects, eq(projects.id, stockMovements.projectId))
    .where(lte(stockMovements.date, asOf))
    .groupBy(stockMovements.projectId, projects.code, projects.name);
  const stockByProject = stock.filter((s) => s.valuePaise !== 0).sort((a, b) => b.valuePaise - a.valuePaise);
  const recentGrns = await db
    .select({
      id: grns.id,
      docNo: grns.docNo,
      grnDate: grns.grnDate,
      vendorName: parties.name,
      projectCode: projects.code,
      acceptedValuePaise: grns.acceptedValuePaise,
      hasRejection: sql<boolean>`exists (select 1 from ${grnLines} l where l.grn_id = ${grns.id} and l.rejected_qty > 0)`,
    })
    .from(grns)
    .innerJoin(parties, eq(parties.id, grns.vendorId))
    .innerJoin(projects, eq(projects.id, grns.projectId))
    .where(eq(grns.status, 'posted'))
    .orderBy(desc(grns.grnDate), desc(grns.postedAt))
    .limit(5);
  const fyFrom = fyRange(fyOf(asOf)).from;
  const [pipe] = await db
    .select({
      awaiting: figure(sql`${purchaseOrders.status} in ('submitted', 'verified')`),
      issued: figure(sql`${purchaseOrders.status} = 'posted' and ${purchaseOrders.receiptStatus} = 'open'`),
      partial: figure(sql`${purchaseOrders.status} = 'posted' and ${purchaseOrders.receiptStatus} = 'partial'`),
      received: figure(sql`${purchaseOrders.status} = 'posted' and ${purchaseOrders.receiptStatus} = 'received' and ${purchaseOrders.poDate} >= ${fyFrom}`),
    })
    .from(purchaseOrders);
  const [notOrdered] = await db
    .select({ n: sql<number>`count(distinct ${indents.id})::int` })
    .from(indents)
    .innerJoin(indentLines, eq(indentLines.indentId, indents.id))
    .where(
      and(
        eq(indents.status, 'posted'),
        sql`${indentLines.qty} > coalesce((
          select sum(${indentAllocationQuantity}) from ${purchaseOrderLines}
          join ${purchaseOrders} on ${purchaseOrders.id} = ${purchaseOrderLines.poId}
          where ${purchaseOrderLines.indentLineId} = ${indentLines.id}
        ), 0)`,
      ),
    );

  const sixFrom = `${shiftMonth(asOf.slice(0, 7), -5)}-01`;
  const monthly = await db
    .select({ month: sql<string>`to_char(${purchaseOrders.poDate}, 'YYYY-MM')`, value: sql<number>`coalesce(sum(${purchaseOrders.totalPaise}), 0)::bigint`.mapWith(Number), count: sql<number>`count(*)::int` })
    .from(purchaseOrders)
    .where(and(inArray(purchaseOrders.status, ['posted']), sql`${purchaseOrders.poDate} between ${sixFrom} and ${asOf}`))
    .groupBy(sql`1`);
  const poValueByMonth = Array.from({ length: 6 }, (_, i) => {
    const month = shiftMonth(asOf.slice(0, 7), i - 5);
    const r = monthly.find((m) => m.month === month);
    return { month, valuePaise: r?.value ?? 0, count: r?.count ?? 0 };
  });

  const vendorSpend = await db
    .select({ vendorId: purchaseOrders.vendorId, name: parties.name, value: sql<number>`sum(${purchaseOrders.totalPaise})::bigint`.mapWith(Number), orders: sql<number>`count(*)::int` })
    .from(purchaseOrders)
    .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrders.status, 'posted'), sql`${purchaseOrders.poDate} between ${fyFrom} and ${asOf}`))
    .groupBy(purchaseOrders.vendorId, parties.name)
    .orderBy(desc(sql`3`));
  const spendTotal = vendorSpend.reduce((t, v) => t + v.value, 0);

  const since = plusDays(asOf, -180);
  const [dl] = await db
    .select({
      deliveries: sql<number>`count(*)::int`,
      onTime: sql<number>`(count(*) filter (where ${grns.grnDate} <= ${purchaseOrders.expectedDate}))::int`,
      dated: sql<number>`(count(*) filter (where ${purchaseOrders.expectedDate} is not null))::int`,
    })
    .from(grns)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, grns.purchaseOrderId))
    .where(and(eq(grns.status, 'posted'), sql`${grns.grnDate} between ${since} and ${asOf}`));
  // A one-table query: drizzle leaves its columns unqualified, so the subqueries name the
  // outer row as purchase_orders.* explicitly (a bare "id" would bind to the inner table).
  const [closed] = await db
    .select({
      closed: sql<number>`count(*)::int`,
      inFull: sql<number>`(count(*) filter (where ${purchaseOrders.receiptStatus} = 'received' and not exists (select 1 from ${purchaseOrderLines} l where l.po_id = purchase_orders.id and l.rejected_qty > 0)))::int`,
      avgDays: sql<string | null>`avg((select min(g.grn_date) from ${grns} g where g.purchase_order_id = purchase_orders.id and g.status = 'posted') - purchase_orders.po_date)::text`,
    })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.status, 'posted'), inArray(purchaseOrders.receiptStatus, ['received', 'short_closed']), sql`${purchaseOrders.poDate} >= ${since}`));

  const exceptions = await db
    .select({
      vendorId: purchaseOrders.vendorId,
      name: parties.name,
      orders: sql<number>`count(*)::int`,
      lateDeliveries: sql<number>`coalesce(sum((select count(*) from ${grns} g where g.purchase_order_id = ${purchaseOrders.id} and g.status = 'posted' and g.grn_date > ${purchaseOrders.expectedDate})), 0)::int`,
      overdueOrders: sql<number>`(count(*) filter (where ${purchaseOrders.receiptStatus} in ('open', 'partial') and ${purchaseOrders.expectedDate} < ${asOf}))::int`,
      rejectedLines: sql<number>`coalesce(sum((select count(*) from ${purchaseOrderLines} l where l.po_id = ${purchaseOrders.id} and l.rejected_qty > 0)), 0)::int`,
      ordered: sql<number>`coalesce(sum((select sum(round(l.qty * l.rate_paise)) from ${purchaseOrderLines} l where l.po_id = ${purchaseOrders.id})), 0)::bigint`.mapWith(Number),
      received: sql<number>`coalesce(sum((select sum(round(l.received_qty * l.rate_paise)) from ${purchaseOrderLines} l where l.po_id = ${purchaseOrders.id})), 0)::bigint`.mapWith(Number),
    })
    .from(purchaseOrders)
    .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrders.status, 'posted'), sql`${purchaseOrders.poDate} >= ${since}`))
    .groupBy(purchaseOrders.vendorId, parties.name);
  const vendorExceptions = exceptions
    .filter((e) => e.lateDeliveries + e.overdueOrders + e.rejectedLines > 0)
    .map(({ ordered, received, ...e }) => ({ ...e, orderedValuePaise: ordered, receivedValuePaise: received }))
    .sort((a, b) => b.lateDeliveries + b.overdueOrders + b.rejectedLines - (a.lateDeliveries + a.overdueOrders + a.rejectedLines))
    .slice(0, 5);

  const low = (await stockBalances(db, {})).filter((b) => b.low);
  const bills = await openBills(db);
  const weekOut = plusDays(asOf, 7);
  const dueSoon = bills.filter((b) => b.dueDate >= asOf && b.dueDate <= weekOut);
  const overdueBills = bills.filter((b) => b.dueDate < asOf);
  const sumFig = (rows: Array<{ outstandingPaise: number }>): PoFigure => ({ count: rows.length, valuePaise: rows.reduce((t, r) => t + r.outstandingPaise, 0) });

  return {
    dueNext15: deliveryFigure(day => day >= asOf && day <= fifteen),
    pipeline: {
      requested: pending?.n ?? 0,
      approvedNotOrdered: notOrdered?.n ?? 0,
      awaitingApproval: fig(pipe?.awaiting),
      issued: fig(pipe?.issued),
      partReceived: fig(pipe?.partial),
      receivedThisFy: fig(pipe?.received),
    },
    poValueByMonth,
    topVendors: {
      totalVendors: vendorSpend.length,
      totalValuePaise: spendTotal,
      top: vendorSpend.slice(0, 5).map((v) => ({ vendorId: v.vendorId, name: v.name, valuePaise: v.value, orders: v.orders, shareBps: spendTotal ? Math.round((v.value * 10000) / spendTotal) : 0 })),
    },
    delivery: {
      deliveries: dl?.dated ?? 0,
      onTimeBps: dl && dl.dated > 0 ? Math.round((dl.onTime * 10000) / dl.dated) : null,
      closedOrders: closed?.closed ?? 0,
      inFullBps: closed && closed.closed > 0 ? Math.round((closed.inFull * 10000) / closed.closed) : null,
      avgDaysToDeliver: closed?.avgDays == null ? null : Math.round(Number(closed.avgDays) * 10) / 10,
    },
    vendorExceptions,
    lowStock: low.slice(0, 8).map((b) => ({ projectId: b.projectId, projectCode: b.projectCode, itemId: b.itemId, itemName: b.itemName, uom: b.uom, qty: b.qty, reorderLevel: b.reorderLevel })),
    lowStockCount: low.length,
    payablesAging: agingBuckets(bills, asOf),
    billsDueNext7: sumFig(dueSoon),
    billsOverdue: sumFig(overdueBills),
    openPos: deliveryFigure(),
    dueThisWeek: deliveryFigure(day => day >= asOf && day <= weekEnd),
    overduePos: deliveryFigure(day => day < asOf),
    unverifiedVendors: vendors?.n ?? 0,
    pendingIndents: pending?.n ?? 0,
    stockByProject,
    stockValuePaise: stockByProject.reduce((s, p) => s + p.valuePaise, 0),
    recentGrns,
  };
}

const RECENT_LIMIT = 8;
const OPEN_LIMIT = 5;
const OPEN_STATUSES = ['draft', 'submitted', 'verified'] as const;

/** Read-only figures for the office dashboard, all in integer paise. */
export async function dashboardSummary(db: DbOrTx, asOf: string, user: AuthUser): Promise<DashboardSummary> {
  const fy = fyOf(asOf);
  const fyFrom = fyRange(fy).from;

  const net = sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number);
  const balance = async (where: ReturnType<typeof and>) => {
    const [row] = await db
      .select({ net })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(lte(journalEntries.date, asOf), where));
    return row?.net ?? 0;
  };

  const cashBankPaise = await balance(and(eq(accounts.isCashBank, true), eq(accounts.isGroup, false)));
  const receivablesPaise = await balance(
    and(eq(accounts.kind, 'asset'), sql`${accounts.controlPartyType} ~ '(^|,)client(,|$)'`),
  );
  const payablesPaise = -(await balance(
    and(eq(accounts.kind, 'liability'), sql`${accounts.controlPartyType} ~ '(^|,)(vendor|contractor)(,|$)'`),
  ));

  const entries = await db
    .select({
      entryId: journalEntries.id,
      entryNo: journalEntries.entryNo,
      date: journalEntries.date,
      narration: journalEntries.narration,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      reversalOf: journalEntries.reversalOf,
    })
    .from(journalEntries)
    .orderBy(desc(journalEntries.createdAt), desc(journalEntries.entryNo))
    .limit(RECENT_LIMIT);
  const amounts = new Map<string, number>();
  if (entries.length > 0) {
    const rows = await db
      .select({
        entryId: journalLines.entryId,
        debit: sql<number>`coalesce(sum(${journalLines.debitPaise}), 0)::bigint`.mapWith(Number),
      })
      .from(journalLines)
      .where(inArray(journalLines.entryId, entries.map((e) => e.entryId)))
      .groupBy(journalLines.entryId);
    for (const r of rows) amounts.set(r.entryId, r.debit);
  }
  const recent: RecentEntry[] = entries.map(({ reversalOf, ...e }) => ({
    ...e,
    amountPaise: amounts.get(e.entryId) ?? 0,
    reversal: reversalOf !== null,
  }));

  const cost = await projectCost(db, { from: fyFrom, to: asOf });
  const projects = cost.projects
    .map((p) => ({
      projectId: p.projectId,
      projectCode: p.projectCode,
      projectName: p.projectName,
      costPaise: p.totalCostPaise,
      revenuePaise: p.revenuePaise,
    }))
    .sort((a, b) => b.costPaise - a.costPaise);

  const openCounts = { draft: 0, submitted: 0, verified: 0 };
  const openDocs: Array<OpenDoc & { createdAt: Date }> = [];
  for (const docType of DOC_TYPES) {
    if (!isRegisteredDocType(docType)) continue;
    const def = getDocType(docType);
    for (const doc of await def.listByStatus(db, [...OPEN_STATUSES])) {
      if (!mayRead(def, user, doc)) continue;
      openCounts[doc.status as (typeof OPEN_STATUSES)[number]] += 1;
      openDocs.push({ docType, id: doc.id, status: doc.status, date: doc.date, amountPaise: doc.amountPaise, narration: doc.narration, projectId: doc.projectId, createdAt: doc.createdAt });
    }
  }
  const open = openDocs
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, OPEN_LIMIT)
    .map(({ createdAt: _, ...d }) => d);

  const procurement = await procurementSummary(db, asOf);
  return { asOf, fy, fyFrom, cashBankPaise, receivablesPaise, payablesPaise, recent, openCounts, open, projects, procurement };
}
