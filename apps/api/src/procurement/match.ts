import { asc, eq, inArray } from 'drizzle-orm';
import { aggregateQtyToMilli, matchLine, milliToQty, qtyToMilli, type MatchStatus } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { getSetting } from '../masters/settings.js';
import { billedByLine } from './purchase-orders.js';

export interface MatchLine {
  lineNo: number;
  poLineId: string;
  description: string;
  unit: string;
  orderedQty: string;
  /** Accepted at site (posted GRNs). */
  receivedQty: string;
  /** This bill's quantity, and every live bill's (this one included). */
  billQty: string;
  billedTotalQty: string;
  poRatePaise: number;
  billRatePaise: number;
  poGstBps: number;
  billGstBps: number;
  status: MatchStatus;
  qtyOk: boolean;
  rateOk: boolean;
}

export interface BillMatch {
  purchaseOrderId: string;
  poNo: string | null;
  tolerancePct: number;
  status: MatchStatus;
  lines: MatchLine[];
  /** Lines of the bill not tied to a PO line (freight, extras). */
  unlinkedLines: number;
}

/**
 * The 3-way match of a bill against its purchase order and the goods received: per linked
 * line, ordered / received / billed quantities and PO vs bill rates, judged with setting
 * `match.tolerance_pct` (`matchLine`). The bill is matched when every linked line is.
 */
export async function billMatch(
  db: DbOrTx,
  bill: { id: string; purchaseOrderId: string | null; lines: Array<{ lineNo: number; poLineId: string | null; qty: string; ratePaise?: number; gstBps: number }> },
): Promise<BillMatch | null> {
  if (!bill.purchaseOrderId) return null;
  const tolerancePct = await getSetting<number>(db, 'match.tolerance_pct');
  const [po] = await db.select({ docNo: purchaseOrders.docNo }).from(purchaseOrders).where(eq(purchaseOrders.id, bill.purchaseOrderId));
  const linked = bill.lines.filter((l) => l.poLineId);
  const ids = linked.map((l) => l.poLineId!);
  const poLines = ids.length
    ? await db.select().from(purchaseOrderLines).where(inArray(purchaseOrderLines.id, ids)).orderBy(asc(purchaseOrderLines.lineNo))
    : [];
  const byId = new Map(poLines.map((l) => [l.id, l]));
  const others = await billedByLine(db, ids, bill.id);
  // A PO line billed on two lines of this bill counts both.
  const thisBill = new Map<string, bigint>();
  for (const l of linked) thisBill.set(l.poLineId!, (thisBill.get(l.poLineId!) ?? 0n) + qtyToMilli(l.qty));
  const lines: MatchLine[] = linked.map((l) => {
    const pl = byId.get(l.poLineId!)!;
    const billedTotal = aggregateQtyToMilli(others.get(pl.id) ?? '0') + thisBill.get(pl.id)!;
    const received = qtyToMilli(pl.receivedQty);
    const m = matchLine({
      receivedQty: milliToQty(received),
      billedQty: milliToQty(billedTotal),
      poRatePaise: pl.ratePaise,
      billRatePaise: l.ratePaise ?? pl.ratePaise,
      poGstBps: pl.gstBps,
      billGstBps: l.gstBps,
      tolerancePct,
    });
    return {
      lineNo: l.lineNo,
      poLineId: pl.id,
      description: pl.description,
      unit: pl.unit,
      orderedQty: milliToQty(qtyToMilli(pl.qty)),
      receivedQty: milliToQty(received),
      billQty: milliToQty(qtyToMilli(l.qty)),
      billedTotalQty: milliToQty(billedTotal),
      poRatePaise: pl.ratePaise,
      billRatePaise: l.ratePaise ?? pl.ratePaise,
      poGstBps: pl.gstBps,
      billGstBps: l.gstBps,
      ...m,
    };
  });
  const status: MatchStatus = lines.some((l) => l.status === 'qty_mismatch')
    ? 'qty_mismatch'
    : lines.some((l) => l.status === 'rate_mismatch')
      ? 'rate_mismatch'
      : 'matched';
  return { purchaseOrderId: bill.purchaseOrderId, poNo: po?.docNo ?? null, tolerancePct, status, lines, unlinkedLines: bill.lines.length - linked.length };
}
