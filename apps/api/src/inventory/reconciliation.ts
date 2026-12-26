import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema, fyOf, fyRange, milliToQty, qtyToMilli } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { withoutMoney } from './common.js';

const query = z.object({ projectId: z.string().uuid().optional(), from: dateSchema.optional(), to: dateSchema.optional() });

const BUCKETS = ['receipts', 'issues', 'toAssets', 'wastage', 'transfersIn', 'transfersOut', 'adjustments'] as const;
type Bucket = (typeof BUCKETS)[number];

/**
 * Which bucket a movement falls in; issues into the asset register are shown apart from issues to
 * work. Returns to stock (Pass 9, 3.2) net off the issues they give back. Opening stock (Pass 11,
 * 3.1) is a receipt.
 */
const bucketSql = sql<Bucket>`case ${stockMovements.type}
  when 'GRN_IN' then 'receipts'
  when 'OPENING' then 'receipts'
  when 'ISSUE' then case when ${stockMovements.sourceType} = 'site_asset' then 'toAssets' else 'issues' end
  when 'RETURN' then 'issues'
  when 'WASTAGE' then 'wastage'
  when 'TRANSFER_IN' then 'transfersIn'
  when 'TRANSFER_OUT' then 'transfersOut'
  else 'adjustments' end`;

/**
 * Stock reconciliation per site and item for a period: opening + receipts − issues to work
 * − taken into assets − wastage + transfers in − transfers out ± adjustments = closing, in
 * quantity and value. Outflows are shown as positive figures; adjustments are signed.
 * Cancelled documents net out (their reversal movements share the type).
 */
export async function stockReconciliation(db: DbOrTx, f: { projectId?: string; projectIds?: string[]; from: string; to: string }) {
  if (f.projectIds?.length === 0) return { from: f.from, to: f.to, rows: [], totals: emptyTotals() };
  const conds: Array<SQL | undefined> = [
    lte(stockMovements.date, f.to),
    f.projectId ? eq(stockMovements.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(stockMovements.projectId, f.projectIds) : undefined,
  ];
  const rows = await db
    .select({
      projectId: stockMovements.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      itemId: stockMovements.itemId,
      itemCode: items.code,
      itemName: items.name,
      uom: items.uom,
      bucket: sql<string>`case when ${stockMovements.date} < ${f.from} then 'opening' else ${bucketSql} end`,
      qty: sql<string>`sum(${stockMovements.qty})::numeric(14,3)::text`,
      value: sql<string>`sum(${stockMovements.valuePaise})::text`,
    })
    .from(stockMovements)
    .innerJoin(projects, eq(projects.id, stockMovements.projectId))
    .innerJoin(items, eq(items.id, stockMovements.itemId))
    .where(and(...conds))
    .groupBy(stockMovements.projectId, projects.code, projects.name, stockMovements.itemId, items.code, items.name, items.uom, sql`8`)
    .orderBy(asc(projects.code), asc(items.name));

  type Acc = { qty: bigint; value: number };
  const byKey = new Map<string, { head: (typeof rows)[number]; b: Record<string, Acc> }>();
  for (const r of rows) {
    const key = `${r.projectId}:${r.itemId}`;
    const e = byKey.get(key) ?? { head: r, b: {} };
    const acc = e.b[r.bucket] ?? { qty: 0n, value: 0 };
    acc.qty += qtyToMilli(r.qty);
    acc.value += Number(r.value);
    e.b[r.bucket] = acc;
    byKey.set(key, e);
  }
  const totals = emptyTotals();
  const out = [...byKey.values()].map(({ head, b }) => {
    const get = (k: string) => b[k] ?? { qty: 0n, value: 0 };
    const opening = get('opening');
    const sign = (k: Bucket) => (k === 'receipts' || k === 'transfersIn' || k === 'adjustments' ? 1n : -1n);
    let closingQty = opening.qty;
    let closingValue = opening.value;
    const figures = {} as Record<Bucket, { qty: string; valuePaise: number }>;
    for (const k of BUCKETS) {
      const v = get(k);
      closingQty += v.qty;
      closingValue += v.value;
      // Outflows are stored negative; show them as positive amounts taken out.
      figures[k] = { qty: milliToQty(v.qty * sign(k)), valuePaise: v.value * Number(sign(k)) };
      totals[`${k}Paise` as const] += v.value * Number(sign(k));
    }
    totals.openingPaise += opening.value;
    totals.closingPaise += closingValue;
    return {
      projectId: head.projectId,
      projectCode: head.projectCode,
      projectName: head.projectName,
      itemId: head.itemId,
      itemCode: head.itemCode,
      itemName: head.itemName,
      uom: head.uom,
      openingQty: milliToQty(opening.qty),
      openingPaise: opening.value,
      receiptsQty: figures.receipts.qty,
      receiptsPaise: figures.receipts.valuePaise,
      issuesQty: figures.issues.qty,
      issuesPaise: figures.issues.valuePaise,
      toAssetsQty: figures.toAssets.qty,
      toAssetsPaise: figures.toAssets.valuePaise,
      wastageQty: figures.wastage.qty,
      wastagePaise: figures.wastage.valuePaise,
      transfersInQty: figures.transfersIn.qty,
      transfersInPaise: figures.transfersIn.valuePaise,
      transfersOutQty: figures.transfersOut.qty,
      transfersOutPaise: figures.transfersOut.valuePaise,
      adjustmentsQty: figures.adjustments.qty,
      adjustmentsPaise: figures.adjustments.valuePaise,
      closingQty: milliToQty(closingQty),
      closingPaise: closingValue,
    };
  });
  return { from: f.from, to: f.to, rows: out, totals };
}

function emptyTotals() {
  return {
    openingPaise: 0,
    receiptsPaise: 0,
    issuesPaise: 0,
    toAssetsPaise: 0,
    wastagePaise: 0,
    transfersInPaise: 0,
    transfersOutPaise: 0,
    adjustmentsPaise: 0,
    closingPaise: 0,
  };
}

/** GET /api/stock/reconciliation?projectId=&from=&to= (default: this FY to date); supervisors: their sites, quantities only. */
export async function reconciliationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/stock/reconciliation', { preHandler: app.authenticate }, async (req) => {
    const q = query.parse(req.query);
    const to = q.to ?? todayIst();
    const from = q.from ?? fyRange(fyOf(to)).from;
    if (from > to) throw new DomainError('BAD_RANGE', 422, 'The period starts after it ends');
    const sup = req.user.role === 'supervisor';
    if (sup && q.projectId && !req.user.projectIds.includes(q.projectId)) throw new DomainError('PROJECT_FORBIDDEN', 403, 'You are not assigned to this project');
    const report = await stockReconciliation(app.db, { projectId: q.projectId, projectIds: sup ? req.user.projectIds : undefined, from, to });
    return sup ? { from, to, rows: report.rows.map(withoutMoney) } : report;
  });
}
