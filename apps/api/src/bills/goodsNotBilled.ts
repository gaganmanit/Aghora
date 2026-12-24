import { and, asc, eq, inArray, isNotNull, isNull, lte, sql, type SQLWrapper } from 'drizzle-orm';
import { aggregateQtyToMilli, GOODS_RECEIVED_NOT_BILLED_ACCOUNT, qtyValuePaise } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { purchaseBillLines, purchaseBills } from '../db/schema/bills.js';
import { parties, projects } from '../db/schema/masters.js';
import { grnLines, grns, purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';

/** One delivery that is not yet fully billed, valued at the order rates (Pass 10, 1.2). */
export interface GoodsNotBilledRow {
  grnId: string;
  grnNo: string | null;
  grnDate: string;
  ageDays: number;
  vendorId: string;
  vendorName: string;
  projectId: string;
  projectCode: string;
  purchaseOrderId: string;
  poNo: string | null;
  valuePaise: number;
}

/** A delivery recorded on site without an order (Pass 9 ruling 12): listed, never valued. */
export interface WaitingDelivery {
  grnId: string;
  grnDate: string;
  vendorName: string;
  projectCode: string;
  challanNo: string | null;
}

export interface GoodsNotBilled {
  asOf: string;
  rows: GoodsNotBilledRow[];
  totalPaise: number;
  /** The 2170 Goods Received Not Billed credit balance as on `asOf` (projects as in the filter). */
  ledgerPaise: number;
  differencePaise: number;
  waitingForOrder: number;
  waiting: WaitingDelivery[];
}

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * Pass 10, 1.2 (research P2, U3): for each posted delivery against an order, dated on or before
 * `asOf`, the quantity accepted per order line, less what posted bills (posting date on or before
 * `asOf`) billed on that line, shared over the order's deliveries oldest first. What is left is
 * valued at the order line's rate; a delivery with nothing left is not listed. The total is set
 * beside the 2170 ledger as on the same day, so a difference shows at once.
 */
export async function goodsNotBilled(db: DbOrTx, q: { asOf: string; projectId?: string }): Promise<GoodsNotBilled> {
  const project = (col: SQLWrapper) => (q.projectId ? sql`${col} = ${q.projectId}` : undefined);
  const lines = await db
    .select({
      grnId: grns.id,
      grnNo: grns.docNo,
      grnDate: grns.grnDate,
      vendorId: grns.vendorId,
      vendorName: parties.name,
      projectId: grns.projectId,
      projectCode: projects.code,
      purchaseOrderId: purchaseOrders.id,
      poNo: purchaseOrders.docNo,
      poLineId: purchaseOrderLines.id,
      acceptedQty: sql<string>`(${grnLines.receivedQty} - ${grnLines.rejectedQty})::text`,
      ratePaise: purchaseOrderLines.ratePaise,
    })
    .from(grnLines)
    .innerJoin(grns, eq(grns.id, grnLines.grnId))
    .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, grnLines.poLineId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, grns.purchaseOrderId))
    .innerJoin(parties, eq(parties.id, grns.vendorId))
    .innerJoin(projects, eq(projects.id, grns.projectId))
    .where(and(eq(grns.status, 'posted'), isNotNull(grns.purchaseOrderId), lte(grns.grnDate, q.asOf), project(grns.projectId)))
    .orderBy(asc(grns.grnDate), asc(grns.docNo), asc(grnLines.lineNo));

  const poLineIds = [...new Set(lines.map((l) => l.poLineId))];
  const billed = new Map<string, bigint>();
  if (poLineIds.length > 0) {
    const rows = await db
      .select({ poLineId: purchaseBillLines.poLineId, qty: sql<string>`sum(${purchaseBillLines.qty})::text` })
      .from(purchaseBillLines)
      .innerJoin(purchaseBills, eq(purchaseBills.id, purchaseBillLines.billId))
      .where(and(inArray(purchaseBillLines.poLineId, poLineIds), eq(purchaseBills.status, 'posted'), lte(purchaseBills.postingDate, q.asOf)))
      .groupBy(purchaseBillLines.poLineId);
    for (const r of rows) billed.set(r.poLineId!, aggregateQtyToMilli(r.qty));
  }

  const byGrn = new Map<string, GoodsNotBilledRow>();
  for (const l of lines) {
    const accepted = aggregateQtyToMilli(l.acceptedQty);
    const billedLeft = billed.get(l.poLineId) ?? 0n;
    const used = accepted < billedLeft ? accepted : billedLeft;
    billed.set(l.poLineId, billedLeft - used);
    const left = accepted - used;
    if (left <= 0n) continue;
    const row = byGrn.get(l.grnId) ?? {
      grnId: l.grnId,
      grnNo: l.grnNo,
      grnDate: l.grnDate,
      ageDays: daysBetween(l.grnDate, q.asOf),
      vendorId: l.vendorId,
      vendorName: l.vendorName,
      projectId: l.projectId,
      projectCode: l.projectCode,
      purchaseOrderId: l.purchaseOrderId,
      poNo: l.poNo,
      valuePaise: 0,
    };
    row.valuePaise += qtyValuePaise(left, l.ratePaise);
    byGrn.set(l.grnId, row);
  }
  const rows = [...byGrn.values()].filter((r) => r.valuePaise > 0);
  const totalPaise = rows.reduce((s, r) => s + r.valuePaise, 0);

  const [ledger] = await db
    .select({ paise: sql<string>`coalesce(sum(${journalLines.creditPaise} - ${journalLines.debitPaise}), 0)::text` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.systemKey, GOODS_RECEIVED_NOT_BILLED_ACCOUNT), lte(journalEntries.date, q.asOf), project(journalLines.projectId)));
  const ledgerPaise = Number(ledger?.paise ?? 0);

  const waiting = await db
    .select({ grnId: grns.id, grnDate: grns.grnDate, vendorName: parties.name, projectCode: projects.code, challanNo: grns.challanNo })
    .from(grns)
    .innerJoin(parties, eq(parties.id, grns.vendorId))
    .innerJoin(projects, eq(projects.id, grns.projectId))
    .where(and(isNull(grns.purchaseOrderId), eq(grns.status, 'draft'), lte(grns.grnDate, q.asOf), project(grns.projectId)))
    .orderBy(asc(grns.grnDate));

  return { asOf: q.asOf, rows, totalPaise, ledgerPaise, differencePaise: ledgerPaise - totalPaise, waitingForOrder: waiting.length, waiting };
}
