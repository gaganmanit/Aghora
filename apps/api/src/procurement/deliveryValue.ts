import { sql } from 'drizzle-orm';
import { purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';

/**
 * Cash-forecast estimate for one PO. Deduct only accepted goods. Clamp over-receipts
 * per line and round the GST-inclusive balance to paise. The issued total retains its
 * original document rounding and is reported separately.
 */
export const deliveryValuePaise = sql<number>`coalesce((
  select sum(round(greatest(l.qty - l.received_qty, 0) * l.rate_paise * (10000 + l.gst_bps) / 10000.0))
  from ${purchaseOrderLines} l where l.po_id = ${purchaseOrders.id}
), 0)::bigint`.mapWith(Number);
