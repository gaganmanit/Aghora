import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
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
   * The contractor's issued orders on the site with a norm on this material that still count:
   * open ones, and closed ones given this material after they closed (Pass 8, 3.4).
   */
  orderCount: number;
  /**
   * What the stock record gave the contractor of this material without naming an order, on or
   * after the earliest order date in the count (older issues, Pass 8, 3.4). While it is not
   * 0 and there is more than one order, the row is the contractor's total across the orders and
   * nothing is suggested (Pass 7 review I-8).
   */
  unassignedQty: string;
}

const roundDiv = (n: bigint, d: bigint) => (2n * n + d) / (2n * d);
const least = (a: bigint, b: bigint) => (a < b ? a : b);

interface ReportedRow {
  woId: string | null;
  date: string;
  milli: bigint;
}

/**
 * Re-review N-3 (the owner's ruling): what posted daily reports gave the contractor of one material
 * from issues that named no contractor, so that no bag is counted twice. The daily report is filled
 * from the day's issues, so a report row may simply repeat an issue tagged to the contractor:
 * - the contractor's tagged issues (gross, before returns) first cover the report rows of their own
 *   order, latest first, then any other report rows;
 * - what is left of the reports came from untagged issues, and is counted up to what untagged
 *   issues (less their returns) put on the site, the earliest rows first.
 * A return to stock of a tagged issue therefore comes off the tagged part only.
 */
export function reportedFromUntagged(reports: ReportedRow[], taggedIssued: Map<string | null, bigint>, untaggedOnSite: bigint): ReportedRow[] {
  const left = reports.map((r) => ({ ...r })).sort((a, b) => b.date.localeCompare(a.date));
  const cover = new Map(taggedIssued);
  for (const r of left) {
    const use = least(cover.get(r.woId) ?? 0n, r.milli);
    r.milli -= use;
    cover.set(r.woId, (cover.get(r.woId) ?? 0n) - use);
  }
  let rest = [...cover.values()].reduce((a, b) => a + (b > 0n ? b : 0n), 0n);
  for (const r of left) {
    const use = least(rest, r.milli);
    r.milli -= use;
    rest -= use;
  }
  let room = untaggedOnSite > 0n ? untaggedOnSite : 0n;
  const out: ReportedRow[] = [];
  for (const r of left.reverse()) {
    const use = least(room, r.milli);
    if (use > 0n) out.push({ ...r, milli: use });
    room -= use;
  }
  return out;
}

/**
 * Material against the norm for a running bill on `wo`, one row per material that a norm on the
 * order's items names. Expected = measured to date (verified sheets up to the bill date) × the
 * norm; allowed adds the norm's tolerance. Issued = what the stock record gave the contractor for
 * this order up to the bill date: issues less returns to stock (Pass 9 review I-5, the owner's
 * ruling that the stock record is the true count), plus what posted daily reports gave the
 * contractor from issues that named no contractor (re-review N-3, see `reportedFromUntagged`).
 * The excess is valued at the site's average issue cost;
 * excess-material deductions on earlier posted bills of the order come off the suggestion, so
 * nothing is taken twice.
 *
 * Pass 8, 3.4: issues name the work order, so each order is checked on its own and its excess
 * suggested. Issues that name no order (older ones) are shown as
 * `unassignedQty` and never split by guesswork: while there are any and the contractor holds
 * more than one counted order with a norm on the material, expected, allowed, issued and
 * deducted-before are the contractor's totals across those orders, and nothing is suggested
 * (the Pass 7 behaviour). Pass 9, 3.2: material returned to stock against an issue to the
 * contractor comes off what was issued, on the order the issue named. A closed order counts only
 * if material was given against it after it closed.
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

  // Pass 9 review I-5 (owner's ruling): the stock record is the true count of material given to the
  // contractor: issues less returns to stock, per named order and unnamed, up to the bill date. The
  // daily report's material rows no longer feed the check, so a report entered net of a return
  // never has the return taken off a second time.
  const given = await db
    .select({
      itemId: stockMovements.itemId,
      woId: stockMovements.workOrderId,
      date: stockMovements.date,
      qty: sql<string>`(-sum(${stockMovements.qty}))::numeric(14,3)::text`,
    })
    .from(stockMovements)
    .where(
      and(
        inArray(stockMovements.itemId, itemIds),
        inArray(stockMovements.type, ['ISSUE', 'RETURN']),
        eq(stockMovements.contractorId, wo.contractorId),
        eq(stockMovements.projectId, wo.projectId),
        lte(stockMovements.date, billDate),
      ),
    )
    .groupBy(stockMovements.itemId, stockMovements.workOrderId, stockMovements.date);
  const issuedRows = given.map((r) => ({ ...r, milli: qtyToMilli(r.qty) }));

  // Re-review N-3 (the owner's ruling): where the stock record names no contractor (every issue
  // before 0051, and "direct work" issues since), the posted daily report says who was given it.
  const reports = await db
    .select({
      itemId: dprMaterials.itemId,
      woId: dprMaterials.workOrderId,
      date: dailyReports.reportDate,
      qty: sql<string>`sum(${dprMaterials.qty})::numeric(14,3)::text`,
    })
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
    .groupBy(dprMaterials.itemId, dprMaterials.workOrderId, dailyReports.reportDate);
  const tagged = await db
    .select({ itemId: stockMovements.itemId, woId: stockMovements.workOrderId, qty: sql<string>`(-sum(${stockMovements.qty}))::numeric(14,3)::text` })
    .from(stockMovements)
    .where(and(inArray(stockMovements.itemId, itemIds), eq(stockMovements.type, 'ISSUE'), eq(stockMovements.contractorId, wo.contractorId), eq(stockMovements.projectId, wo.projectId), lte(stockMovements.date, billDate)))
    .groupBy(stockMovements.itemId, stockMovements.workOrderId);
  const untagged = await db
    .select({ itemId: stockMovements.itemId, qty: sql<string>`(-sum(${stockMovements.qty}))::numeric(14,3)::text` })
    .from(stockMovements)
    .where(and(inArray(stockMovements.itemId, itemIds), inArray(stockMovements.type, ['ISSUE', 'RETURN']), isNull(stockMovements.contractorId), eq(stockMovements.projectId, wo.projectId), lte(stockMovements.date, billDate)))
    .groupBy(stockMovements.itemId);
  for (const itemId of itemIds) {
    const extra = reportedFromUntagged(
      reports.filter((r) => r.itemId === itemId).map((r) => ({ woId: r.woId, date: r.date, milli: qtyToMilli(r.qty) })),
      new Map(tagged.filter((t) => t.itemId === itemId).map((t) => [t.woId, qtyToMilli(t.qty)])),
      qtyToMilli(untagged.find((u) => u.itemId === itemId)?.qty ?? '0'),
    );
    for (const r of extra) issuedRows.push({ itemId, woId: r.woId, date: r.date, qty: milliToQty(r.milli), milli: r.milli });
  }

  // When each of the orders closed (IST date); open orders are absent.
  const closings = await db
    .select({ id: workOrders.id, woDate: workOrders.woDate, closedOn: sql<string | null>`case when ${workOrders.workStatus} = 'closed' then (${workOrders.closedAt} at time zone 'Asia/Kolkata')::date::text end` })
    .from(workOrders)
    .where(inArray(workOrders.id, woIds));
  const closingOf = new Map(closings.map((c) => [c.id, c]));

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
    const forItem = issuedRows.filter((r) => r.itemId === itemId);
    // Orders that count: this one, open ones, and closed ones given this material after closing.
    const counted = new Set(
      normed
        .filter((n) => n.itemId === itemId)
        .map((n) => n.woId)
        .filter((id) => {
          const c = closingOf.get(id);
          if (id === wo.id || !c?.closedOn) return true;
          return forItem.some((r) => r.woId === id && r.date > c.closedOn! && r.milli > 0n);
        }),
    );
    const all = normed.filter((n) => n.itemId === itemId && counted.has(n.woId));
    const orderCount = counted.size;
    const since = [...counted].map((id) => closingOf.get(id)?.woDate ?? '').sort()[0] ?? '';
    const unassignedSum = forItem.filter((r) => r.woId === null && r.date >= since).reduce((a, r) => a + r.milli, 0n);
    const unassigned = unassignedSum > 0n ? unassignedSum : 0n;
    // The Pass 7 contractor total while unnamed rows remain and the order is not the only one.
    const total = unassigned > 0n && orderCount > 1;
    const lines = total ? all : all.filter((n) => n.woId === wo.id);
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
    // The contractor's total; or this order's rows, with the unnamed ones when it is the only order (as in Pass 7).
    const gotSum = forItem
      .filter((r) => (total && (r.woId === null || counted.has(r.woId))) || r.woId === wo.id || (orderCount === 1 && r.woId === null))
      .reduce((a, r) => a + r.milli, 0n);
    const got = gotSum > 0n ? gotSum : 0n;
    const excess = got > allowed ? got - allowed : 0n;
    const avgRatePaise = rateBy.get(itemId) ?? 0;
    const excessValuePaise = qtyValuePaise(excess, avgRatePaise);
    const deductedBeforePaise = Math.min(total ? sharedLeft : ownLeft, excessValuePaise);
    if (total) sharedLeft -= deductedBeforePaise;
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
      suggestedPaise: total ? 0 : Math.max(excessValuePaise - deductedBeforePaise, 0),
      orderCount,
      unassignedQty: milliToQty(unassigned),
    });
  }
  return rows;
}
