import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { DOC_TYPES, fyOf, fyRange, type DocStatus, type DocType } from '@aghora/shared';
import { getDocType, isRegisteredDocType, mayRead } from '../approvals/workflow.js';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { projectCost } from '../reports/project-cost.js';
import { parties, projects } from '../db/schema/masters.js';
import { grnLines, grns, indents, purchaseOrders, stockMovements } from '../db/schema/procurement.js';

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

export interface ProcurementSummary {
  /** Issued orders still awaiting delivery (open or partly received), at their order value. */
  openPos: PoFigure;
  /** Of those, expected within the next 7 days (as of `asOf`, inclusive). */
  dueThisWeek: PoFigure;
  /** Of those, expected before `asOf`. */
  overduePos: PoFigure;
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
  const [po] = await db
    .select({
      open: figure(sql`true`),
      due: figure(sql`${purchaseOrders.expectedDate} between ${asOf} and ${weekEnd}`),
      overdue: figure(sql`${purchaseOrders.expectedDate} < ${asOf}`),
    })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.status, 'posted'), inArray(purchaseOrders.receiptStatus, ['open', 'partial'])));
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
  return {
    openPos: fig(po?.open),
    dueThisWeek: fig(po?.due),
    overduePos: fig(po?.overdue),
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
