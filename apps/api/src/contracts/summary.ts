import type { FastifyInstance } from 'fastify';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { CONTRACTOR_ADVANCES_ACCOUNT, fyOf, fyRange, RETENTION_PAYABLE_ACCOUNT } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { measurementBooks, raBills, workOrders } from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { cessByProject } from './cess.js';

/** Credit balance (credit − debit) of an account over contractor parties. */
async function contractorLedger(db: DbOrTx, code: string): Promise<number> {
  const [r] = await db
    .select({ v: sql<string>`coalesce(sum(${journalLines.creditPaise} - ${journalLines.debitPaise}), 0)::text` })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .innerJoin(parties, eq(parties.id, journalLines.partyId))
    .where(and(eq(accounts.systemKey, code), eq(parties.type, 'contractor')));
  return Number(r?.v ?? 0);
}

/**
 * Contracts KPIs for dashboards (read-only): active work orders and their value, RA bills
 * waiting for approval and approved this financial year, retention held and advances out
 * (from the ledger), measurements awaiting verification or billing, and the same per project.
 */
export async function contractsSummary(db: DbOrTx, today = todayIst()) {
  const fy = fyOf(today);
  const { from } = fyRange(fy);
  const [wo] = await db
    .select({
      active: sql<number>`count(*) filter (where ${workOrders.status} = 'posted' and ${workOrders.workStatus} = 'open')::int`,
      activeValue: sql<string>`coalesce(sum(${workOrders.valuePaise}) filter (where ${workOrders.status} = 'posted' and ${workOrders.workStatus} = 'open'), 0)::text`,
      awaiting: sql<number>`count(*) filter (where ${workOrders.status} in ('submitted', 'verified'))::int`,
      drafts: sql<number>`count(*) filter (where ${workOrders.status} = 'draft')::int`,
    })
    .from(workOrders);
  const [ra] = await db
    .select({
      pending: sql<number>`count(*) filter (where ${raBills.status} in ('submitted', 'verified'))::int`,
      pendingNet: sql<string>`coalesce(sum(${raBills.netPayablePaise}) filter (where ${raBills.status} in ('submitted', 'verified')), 0)::text`,
      pendingTotal: sql<string>`coalesce(sum(${raBills.totalPaise}) filter (where ${raBills.status} in ('submitted', 'verified')), 0)::text`,
      drafts: sql<number>`count(*) filter (where ${raBills.status} = 'draft')::int`,
      approvedFy: sql<number>`count(*) filter (where ${raBills.status} = 'posted' and ${raBills.billDate} >= ${from})::int`,
      approvedFyGross: sql<string>`coalesce(sum(${raBills.grossPaise}) filter (where ${raBills.status} = 'posted' and ${raBills.billDate} >= ${from}), 0)::text`,
      approvedFyNet: sql<string>`coalesce(sum(${raBills.netPayablePaise}) filter (where ${raBills.status} = 'posted' and ${raBills.billDate} >= ${from}), 0)::text`,
      deductionsFy: sql<string>`coalesce(sum(${raBills.deductionsPaise}) filter (where ${raBills.status} = 'posted' and ${raBills.billDate} >= ${from}), 0)::text`,
    })
    .from(raBills);
  const [mb] = await db
    .select({
      awaiting: sql<number>`count(*) filter (where ${measurementBooks.status} = 'submitted')::int`,
      drafts: sql<number>`count(*) filter (where ${measurementBooks.status} = 'draft')::int`,
      unbilled: sql<number>`count(*) filter (where ${measurementBooks.status} = 'posted' and ${measurementBooks.raBillId} is null)::int`,
      oldestAwaiting: sql<string | null>`min(${measurementBooks.mbDate}) filter (where ${measurementBooks.status} = 'submitted')::text`,
    })
    .from(measurementBooks);
  const activeProjects = await db
    .select({ projectId: projects.id, projectCode: projects.code, projectName: projects.name })
    .from(projects)
    .where(eq(projects.status, 'active'))
    .orderBy(projects.code);
  const woBy = new Map(
    (
      await db
        .select({
          projectId: workOrders.projectId,
          active: sql<number>`count(*) filter (where ${workOrders.workStatus} = 'open')::int`,
          value: sql<string>`coalesce(sum(${workOrders.valuePaise}), 0)::text`,
        })
        .from(workOrders)
        .where(eq(workOrders.status, 'posted'))
        .groupBy(workOrders.projectId)
    ).map((r) => [r.projectId, r]),
  );
  const billed = await db
    .select({
      projectId: raBills.projectId,
      gross: sql<string>`coalesce(sum(${raBills.grossPaise}), 0)::text`,
      retention: sql<string>`coalesce(sum(${raBills.retentionPaise}), 0)::text`,
    })
    .from(raBills)
    .where(eq(raBills.status, 'posted'))
    .groupBy(raBills.projectId);
  const billedBy = new Map(billed.map((b) => [b.projectId, b]));
  const ids = activeProjects.map((p) => p.projectId);
  const pendingMb = ids.length
    ? await db
        .select({ projectId: measurementBooks.projectId, n: sql<number>`count(*)::int` })
        .from(measurementBooks)
        .where(and(inArray(measurementBooks.projectId, ids), eq(measurementBooks.status, 'submitted')))
        .groupBy(measurementBooks.projectId)
    : [];
  const pendingBy = new Map(pendingMb.map((p) => [p.projectId, p.n]));
  const fyBills = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(raBills)
    .where(and(eq(raBills.status, 'posted'), gte(raBills.billDate, from)));

  return {
    asOf: today,
    fy,
    workOrders: { active: wo!.active, activeValuePaise: Number(wo!.activeValue), awaitingApproval: wo!.awaiting, drafts: wo!.drafts },
    raBills: {
      pending: ra!.pending,
      pendingNetPaise: Number(ra!.pendingNet),
      pendingTotalPaise: Number(ra!.pendingTotal),
      drafts: ra!.drafts,
      approvedFy: ra!.approvedFy,
      approvedFyGrossPaise: Number(ra!.approvedFyGross),
      approvedFyNetPaise: Number(ra!.approvedFyNet),
      deductionsFyPaise: Number(ra!.deductionsFy),
    },
    retentionHeldPaise: await contractorLedger(db, RETENTION_PAYABLE_ACCOUNT),
    advanceOutstandingPaise: 0 - (await contractorLedger(db, CONTRACTOR_ADVANCES_ACCOUNT)),
    contractorPayablePaise: await contractorLedger(db, '2110'),
    measurements: { awaitingVerification: mb!.awaiting, drafts: mb!.drafts, verifiedUnbilled: mb!.unbilled, oldestAwaitingDate: mb!.oldestAwaiting },
    projects: activeProjects
      .map((p) => ({
        projectId: p.projectId,
        projectCode: p.projectCode,
        projectName: p.projectName,
        activeWorkOrders: woBy.get(p.projectId)?.active ?? 0,
        contractValuePaise: Number(woBy.get(p.projectId)?.value ?? 0),
        billedGrossPaise: Number(billedBy.get(p.projectId)?.gross ?? 0),
        retentionPaise: Number(billedBy.get(p.projectId)?.retention ?? 0),
        measurementsAwaiting: pendingBy.get(p.projectId) ?? 0,
      }))
      .filter((p) => p.contractValuePaise > 0 || p.billedGrossPaise > 0 || p.measurementsAwaiting > 0),
    postedBillsFy: fyBills[0]!.n,
    /** Pass 9, 3.5: the 1% construction cess of each active site (a status; nothing is posted). */
    cess: await cessByProject(db),
  };
}

export async function contractSummaryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/contracts/summary', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async () => contractsSummary(app.db));
}

