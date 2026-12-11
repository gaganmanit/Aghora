import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { DOC_TYPES, fyOf, fyRange, type DocStatus, type DocType } from '@aghora/shared';
import { getDocType, isRegisteredDocType, mayRead } from '../approvals/workflow.js';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { projectCost } from '../reports/project-cost.js';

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

  return { asOf, fy, fyFrom, cashBankPaise, receivablesPaise, payablesPaise, recent, openCounts, open, projects };
}
