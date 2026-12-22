import { and, asc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import { milliToQty, qtyToMilli, qtyValuePaise } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { materialNorms, measurementBooks, measurementLines, raBillDeductions, raBills, workOrderItems, workOrders } from '../db/schema/contracts.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { dailyReports, dprMaterials } from '../db/schema/site.js';

export interface MaterialCheckRow {
  itemId: string;
  itemName: string;
  uom: string;
  normQtyPerUnit: string;
  tolerancePct: number;
  measuredQtyToDate: string;
  expectedQty: string;
  allowedQty: string;
  issuedQtyToDate: string;
  excessQty: string;
  avgRatePaise: number;
  excessValuePaise: number;
  deductedBeforePaise: number;
  suggestedPaise: number;
  /**
   * The contractor's issued orders on the site with a norm on this material. Issues do not name
   * the order, so with more than one the row is the contractor's total across them all and
   * nothing is suggested as a deduction (Pass 7 review I-8).
   */
  orderCount: number;
}

const roundDiv = (n: bigint, d: bigint) => (2n * n + d) / (2n * d);

/**
 * Material against the norm for a running bill on `wo`, one row per material that a norm on the
 * order's items names. Expected = measured to date (verified sheets up to the bill date) × the
 * norm; allowed adds the norm's tolerance. Issued = what posted daily reports of the site gave
 * to this contractor up to the bill date. The excess is valued at the site's average issue
 * cost; excess-material deductions on earlier posted bills of the order come off the
 * suggestion, so nothing is taken twice.
 *
 * Issues name the contractor, not the order. When the contractor holds more than one issued
 * order on the site with a norm on the material, expected, allowed and deducted-before are
 * the contractor's totals across those orders (`orderCount`), and nothing is suggested: the
 * office splits the excess by hand.
 */
export async function materialCheck(db: DbOrTx, wo: { id: string; projectId: string; contractorId: string }, billDate: string): Promise<MaterialCheckRow[]> {
  const mine = await db
    .select({ itemId: materialNorms.itemId })
    .from(workOrderItems)
    .innerJoin(materialNorms, eq(materialNorms.id, workOrderItems.normId))
    .where(eq(workOrderItems.workOrderId, wo.id))
    .orderBy(asc(workOrderItems.lineNo));
  if (mine.length === 0) return [];
  const itemIds = [...new Set(mine.map((n) => n.itemId))];

  // The norm lines of this order and of the contractor's other issued orders on the site.
  const normed = await db
    .select({
      woId: workOrderItems.workOrderId,
      woItemId: workOrderItems.id,
      itemId: materialNorms.itemId,
      itemName: items.name,
      uom: items.uom,
      perUnit: materialNorms.qtyPerUnit,
      tolerancePct: materialNorms.tolerancePct,
    })
    .from(workOrderItems)
    .innerJoin(workOrders, eq(workOrders.id, workOrderItems.workOrderId))
    .innerJoin(materialNorms, eq(materialNorms.id, workOrderItems.normId))
    .innerJoin(items, eq(items.id, materialNorms.itemId))
    .where(and(
      inArray(materialNorms.itemId, itemIds),
      or(eq(workOrders.id, wo.id), and(eq(workOrders.contractorId, wo.contractorId), eq(workOrders.projectId, wo.projectId), eq(workOrders.status, 'posted'))),
    ))
    .orderBy(asc(workOrders.woDate), asc(workOrderItems.lineNo));
  const woIds = [...new Set(normed.map((n) => n.woId))];

  const measured = await db
    .select({ id: measurementLines.woItemId, qty: sql<string>`sum(${measurementLines.qty})::numeric(14,3)::text` })
    .from(measurementLines)
    .innerJoin(measurementBooks, eq(measurementBooks.id, measurementLines.mbId))
    .where(and(inArray(measurementBooks.workOrderId, woIds), eq(measurementBooks.status, 'posted'), lte(measurementBooks.mbDate, billDate)))
    .groupBy(measurementLines.woItemId);
  const measuredBy = new Map(measured.map((m) => [m.id, qtyToMilli(m.qty)]));

  const issued = await db
    .select({ itemId: dprMaterials.itemId, qty: sql<string>`sum(${dprMaterials.qty})::numeric(14,3)::text` })
    .from(dprMaterials)
    .innerJoin(dailyReports, eq(dailyReports.id, dprMaterials.dprId))
    .where(
      and(
        inArray(dprMaterials.itemId, itemIds),
        eq(dprMaterials.contractorId, wo.contractorId),
        eq(dailyReports.projectId, wo.projectId),
        eq(dailyReports.status, 'posted'),
        lte(dailyReports.reportDate, billDate),
      ),
    )
    .groupBy(dprMaterials.itemId);
  const issuedBy = new Map(issued.map((r) => [r.itemId, qtyToMilli(r.qty)]));

  const rates = await db
    .select({
      itemId: stockMovements.itemId,
      rate: sql<string>`coalesce(round(sum(-${stockMovements.valuePaise}) / nullif(sum(-${stockMovements.qty}), 0)), 0)::bigint::text`,
    })
    .from(stockMovements)
    .where(and(inArray(stockMovements.itemId, itemIds), eq(stockMovements.projectId, wo.projectId), eq(stockMovements.type, 'ISSUE'), lte(stockMovements.date, billDate)))
    .groupBy(stockMovements.itemId);
  const rateBy = new Map(rates.map((r) => [r.itemId, Number(r.rate)]));

  const deducted = await db
    .select({ woId: raBills.workOrderId, v: sql<string>`coalesce(sum(${raBillDeductions.amountPaise}), 0)::text` })
    .from(raBillDeductions)
    .innerJoin(raBills, eq(raBills.id, raBillDeductions.raBillId))
    .where(and(inArray(raBills.workOrderId, woIds), eq(raBills.status, 'posted'), eq(raBillDeductions.kind, 'excess_material')))
    .groupBy(raBills.workOrderId);
  const deductedBy = new Map(deducted.map((d) => [d.woId, Number(d.v)]));
  // What is left to set against each row: this order's deductions for its own rows, and all the
  // contractor's orders' deductions for rows shared between orders.
  let ownLeft = deductedBy.get(wo.id) ?? 0;
  let sharedLeft = [...deductedBy.values()].reduce((a, b) => a + b, 0);

  const rows: MaterialCheckRow[] = [];
  for (const itemId of itemIds) {
    const all = normed.filter((n) => n.itemId === itemId);
    const orderCount = new Set(all.map((n) => n.woId)).size;
    const lines = orderCount > 1 ? all : all.filter((n) => n.woId === wo.id);
    const first = lines.find((n) => n.woId === wo.id) ?? lines[0]!;
    let measuredMilli = 0n,
      expected = 0n,
      allowed = 0n;
    for (const l of lines) {
      const done = measuredBy.get(l.woItemId) ?? 0n;
      const exp = roundDiv(done * qtyToMilli(l.perUnit), 1000n);
      measuredMilli += done;
      expected += exp;
      allowed += roundDiv(exp * BigInt(10_000 + Math.round(Number(l.tolerancePct) * 100)), 10_000n);
    }
    const got = issuedBy.get(itemId) ?? 0n;
    const excess = got > allowed ? got - allowed : 0n;
    const avgRatePaise = rateBy.get(itemId) ?? 0;
    const excessValuePaise = qtyValuePaise(excess, avgRatePaise);
    const deductedBeforePaise = Math.min(orderCount > 1 ? sharedLeft : ownLeft, excessValuePaise);
    if (orderCount > 1) sharedLeft -= deductedBeforePaise;
    else ownLeft -= deductedBeforePaise;
    rows.push({
      itemId,
      itemName: first.itemName,
      uom: first.uom,
      normQtyPerUnit: milliToQty(qtyToMilli(first.perUnit)),
      tolerancePct: Number(first.tolerancePct),
      measuredQtyToDate: milliToQty(measuredMilli),
      expectedQty: milliToQty(expected),
      allowedQty: milliToQty(allowed),
      issuedQtyToDate: milliToQty(got),
      excessQty: milliToQty(excess),
      avgRatePaise,
      excessValuePaise,
      deductedBeforePaise,
      suggestedPaise: orderCount > 1 ? 0 : Math.max(excessValuePaise - deductedBeforePaise, 0),
      orderCount,
    });
  }
  return rows;
}
