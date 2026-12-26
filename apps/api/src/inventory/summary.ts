import type { FastifyInstance } from 'fastify';
import { and, between, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { assetWriteoffs, siteAssets, stockAudits, stockTransfers, wastageLogs } from '../db/schema/inventory.js';
import { stockMovements } from '../db/schema/procurement.js';
import { listAssets } from './assets.js';
import { openRecoveryTotal } from './recoveries.js';
import { stockBalances } from '../procurement/stock.js';

const query = z.object({ asOf: dateSchema.optional() });

/**
 * Inventory figures for dashboards (all money in paise): stock value per site; physical
 * audits waiting for approval and their variances; wastage this month against material
 * issued to work; assets by condition and those due a check-in; open contractor recoveries;
 * transfers and write-offs waiting for approval.
 */
export async function inventorySummary(db: DbOrTx, asOf = todayIst()) {
  const monthStart = `${asOf.slice(0, 8)}01`;
  const balances = await stockBalances(db, {});
  const bySite = new Map<string, { projectId: string; projectCode: string; projectName: string; valuePaise: number; items: number; low: number }>();
  for (const b of balances) {
    const s = bySite.get(b.projectId) ?? { projectId: b.projectId, projectCode: b.projectCode, projectName: b.projectName, valuePaise: 0, items: 0, low: 0 };
    s.valuePaise += b.valuePaise;
    if (Number(b.qty) > 0) s.items += 1;
    if (b.low) s.low += 1;
    bySite.set(b.projectId, s);
  }
  const stockByProject = [...bySite.values()].sort((a, b) => b.valuePaise - a.valuePaise);

  const [audits] = await db
    .select({
      pending: sql<number>`count(*)::int`,
      withVariance: sql<number>`(count(*) filter (where ${stockAudits.flaggedCount} > 0))::int`,
      flaggedLines: sql<number>`coalesce(sum(${stockAudits.flaggedCount}), 0)::int`,
      shortage: sql<string>`coalesce(sum(${stockAudits.shortagePaise}), 0)::text`,
      excess: sql<string>`coalesce(sum(${stockAudits.excessPaise}), 0)::text`,
    })
    .from(stockAudits)
    .where(eq(stockAudits.status, 'submitted'));
  const [lastAudit] = await db
    .select({ variancePaise: sql<string>`coalesce(sum(${stockAudits.shortagePaise} - ${stockAudits.excessPaise}), 0)::text`, count: sql<number>`count(*)::int` })
    .from(stockAudits)
    .where(and(eq(stockAudits.status, 'posted'), between(stockAudits.auditDate, monthStart, asOf)));

  const [wastage] = await db
    .select({ count: sql<number>`count(*)::int`, value: sql<string>`coalesce(sum(${wastageLogs.valuePaise}), 0)::text` })
    .from(wastageLogs)
    .where(and(eq(wastageLogs.status, 'posted'), between(wastageLogs.wastageDate, monthStart, asOf)));
  const [wastagePending] = await db.select({ count: sql<number>`count(*)::int` }).from(wastageLogs).where(eq(wastageLogs.status, 'submitted'));
  const [issued] = await db
    .select({ value: sql<string>`coalesce(-sum(${stockMovements.valuePaise}), 0)::text` })
    .from(stockMovements)
    // Issues to work, less what came back to stock against them (Pass 9, 3.2).
    .where(and(inArray(stockMovements.type, ['ISSUE', 'RETURN']), sql`${stockMovements.sourceType} <> 'site_asset'`, between(stockMovements.date, monthStart, asOf)));
  const wastageValue = Number(wastage?.value ?? 0);
  const issuedValue = Number(issued?.value ?? 0);

  const byCondition = await db
    .select({ condition: siteAssets.condition, assets: sql<number>`count(*)::int`, pieces: sql<number>`coalesce(sum(${siteAssets.qty}), 0)::int`, cost: sql<string>`coalesce(sum(${siteAssets.costPaise}), 0)::text` })
    .from(siteAssets)
    .groupBy(siteAssets.condition);
  const conditions = { active: 0, under_repair: 0, damaged: 0, written_off: 0 } as Record<string, number>;
  let assetCost = 0;
  for (const r of byCondition) {
    conditions[r.condition] = r.assets;
    assetCost += Number(r.cost);
  }
  const due = (await listAssets(db, { due: '1' }, asOf)).sort((a, b) => (a.verificationDueOn ?? '').localeCompare(b.verificationDueOn ?? ''));

  const [transfers] = await db.select({ count: sql<number>`count(*)::int` }).from(stockTransfers).where(eq(stockTransfers.status, 'submitted'));
  const [writeoffs] = await db.select({ count: sql<number>`count(*)::int` }).from(assetWriteoffs).where(eq(assetWriteoffs.status, 'submitted'));
  return {
    asOf,
    monthStart,
    stockValuePaise: stockByProject.reduce((s, p) => s + p.valuePaise, 0),
    stockByProject,
    lowStockItems: balances.filter((b) => b.low).length,
    sitesWithStock: stockByProject.filter((p) => p.items > 0).length,
    audits: {
      awaitingApproval: audits?.pending ?? 0,
      withVariance: audits?.withVariance ?? 0,
      flaggedLines: audits?.flaggedLines ?? 0,
      shortagePaise: Number(audits?.shortage ?? 0),
      excessPaise: Number(audits?.excess ?? 0),
      postedThisMonth: lastAudit?.count ?? 0,
      netShortageThisMonthPaise: Number(lastAudit?.variancePaise ?? 0),
    },
    wastageMtd: {
      count: wastage?.count ?? 0,
      valuePaise: wastageValue,
      awaitingApproval: wastagePending?.count ?? 0,
      issuedToWorkPaise: issuedValue,
      /** Wastage as a percent of material issued to work this month (null when nothing was issued). */
      pctOfIssued: issuedValue > 0 ? Math.round((wastageValue * 10000) / issuedValue) / 100 : null,
    },
    assets: {
      byCondition: conditions,
      total: Object.values(conditions).reduce((s, n) => s + n, 0) - (conditions.written_off ?? 0),
      bookCostPaise: assetCost,
      dueVerification: due.length,
      due: due.slice(0, 10).map((a) => ({ id: a.id, tag: a.tag, name: a.name, projectCode: a.projectCode, custodianName: a.custodianName, verificationDueOn: a.verificationDueOn })),
    },
    recoveries: await openRecoveryTotal(db),
    transfersAwaitingApproval: transfers?.count ?? 0,
    writeoffsAwaitingApproval: writeoffs?.count ?? 0,
  };
}

/** GET /api/inventory/summary?asOf= (office roles). */
export async function inventorySummaryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/inventory/summary', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const q = query.parse(req.query);
    return inventorySummary(app.db, q.asOf ?? todayIst());
  });
}
