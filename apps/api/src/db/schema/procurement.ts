import { sql } from 'drizzle-orm';
import { TRADES } from '@aghora/shared';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { journalEntries } from './accounting.js';
import { users } from './identity.js';
import { parties, projects } from './masters.js';
import { DOC_STATUSES } from './vouchers.js';

const money = (name: string) => bigint(name, { mode: 'number' }).notNull();
const qty = (name: string) => numeric(name, { precision: 14, scale: 3 });

export const ITEM_CATEGORIES = ['material', 'tool', 'machinery', 'consumable'] as const;
export const PO_RECEIPT_STATUSES = ['open', 'partial', 'received', 'short_closed'] as const;
export const STOCK_MOVEMENT_TYPES = ['GRN_IN', 'ISSUE', 'WASTAGE', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT', 'RETURN', 'OPENING'] as const;
const statusCheck = (name: string, col: unknown) =>
  check(name, sql`${col} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`);

/** Materials, tools, machinery and consumables bought for sites. */
export const items = pgTable(
  'items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    category: text('category', { enum: ITEM_CATEGORIES }).notNull(),
    uom: text('uom').notNull(),
    hsnSac: text('hsn_sac'),
    gstBps: integer('gst_bps').notNull(),
    reorderLevel: qty('reorder_level'),
    active: boolean('active').notNull().default(true),
    /** Pass 13, 1.6: deliveries ask for brand, batch and a test certificate (or why none). */
    needsCertificate: boolean('needs_certificate').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('items_category_check', sql`${t.category} in ('material', 'tool', 'machinery', 'consumable')`),
    check('items_gst_check', sql`${t.gstBps} >= 0 and ${t.gstBps} <= 10000`),
    check('items_reorder_check', sql`${t.reorderLevel} is null or ${t.reorderLevel} >= 0`),
  ],
);
export type Item = typeof items.$inferSelect;

/** Pass 13, 1.3: a reorder level per site. Where none is set, the item's own level applies. */
export const itemSiteLevels = pgTable(
  'item_site_levels',
  {
    itemId: uuid('item_id').notNull().references(() => items.id),
    projectId: uuid('project_id').notNull().references(() => projects.id),
    reorderLevel: qty('reorder_level').notNull(),
    reorderQty: qty('reorder_qty'),
    updatedBy: uuid('updated_by').notNull().references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.projectId] }),
    check('item_site_levels_check', sql`${t.reorderLevel} >= 0 and (${t.reorderQty} is null or ${t.reorderQty} > 0)`),
    index('item_site_levels_project_idx').on(t.projectId),
  ],
);

/** Agreed rate of a vendor for an item; rank 1 is the preferred vendor. One row per vendor and item. */
export const vendorItems = pgTable(
  'vendor_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => parties.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    ratePaise: money('rate_paise'),
    gstBps: integer('gst_bps').notNull(),
    preferredRank: integer('preferred_rank').notNull().default(1),
    validFrom: date('valid_from').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('vendor_items_vendor_item_unique').on(t.vendorId, t.itemId),
    check('vendor_items_rate_check', sql`${t.ratePaise} > 0`),
    check('vendor_items_rank_check', sql`${t.preferredRank} >= 1`),
    index('vendor_items_item_idx').on(t.itemId),
  ],
);

/**
 * A physical verification visit to a vendor. Draft while photos are being attached; once
 * recorded (status posted) it sets the vendor's verification status.
 */
export const vendorVerifications = pgTable(
  'vendor_verifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => parties.id),
    outcome: text('outcome', { enum: ['verified', 'rejected'] }).notNull(),
    /** Vendor identity revision reviewed when this visit started. Null on legacy visits. */
    verificationRevision: uuid('verification_revision'),
    note: text('note'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    accuracyM: doublePrecision('accuracy_m'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('vendor_verifications_outcome_check', sql`${t.outcome} in ('verified', 'rejected')`),
    check('vendor_verifications_status_check', sql`${t.status} in ('draft', 'posted', 'cancelled')`),
    check('vendor_verifications_recorded_check', sql`(${t.status} = 'posted') = (${t.recordedAt} is not null)`),
    index('vendor_verifications_vendor_idx').on(t.vendorId),
  ],
);

/** Site requisition. Numbered (IND series) when first submitted; approval is the workflow's. */
export const indents = pgTable(
  'indents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    requiredBy: date('required_by').notNull(),
    note: text('note'),
    /** Immutable identity of an optional operator-keyed initial creation request. */
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    statusCheck('indents_status_check', t.status),
    check('indents_numbered_check', sql`${t.status} in ('draft', 'cancelled') or ${t.docNo} is not null`),
    index('indents_status_idx').on(t.status),
    index('indents_project_idx').on(t.projectId),
    check('indents_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} is not null and ${t.requestFingerprint} ~ '^[a-f0-9]{64}$')`),
    uniqueIndex('indents_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
  ],
);

export const indentLines = pgTable(
  'indent_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    indentId: uuid('indent_id')
      .notNull()
      .references(() => indents.id),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    qty: qty('qty').notNull(),
    note: text('note'),
  },
  (t) => [unique('indent_lines_indent_line_unique').on(t.indentId, t.lineNo), check('indent_lines_qty_check', sql`${t.qty} > 0`)],
);

/**
 * Purchase order to a vendor, delivered to a project site. Numbered (PO series, its own
 * gapless register; not a journal entry) on approval, when it is issued (status posted).
 * `receipt_status` follows the GRNs once issued.
 */
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    poDate: date('po_date').notNull(),
    expectedDate: date('expected_date'),
    /** The project site's state: goods are delivered there. */
    placeOfSupply: text('place_of_supply').notNull(),
    interState: boolean('inter_state').notNull(),
    terms: text('terms'),
    notes: text('notes'),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
    roundOffPaise: money('round_off_paise'),
    totalPaise: money('total_paise'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    receiptStatus: text('receipt_status', { enum: PO_RECEIPT_STATUSES }).notNull().default('open'),
    shortCloseReason: text('short_close_reason'),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    /** Pass 7, 3.4: changes accepted since issue, and a proposed change waiting for approval. */
    amendmentNo: integer('amendment_no').notNull().default(0),
    pendingAmendment: jsonb('pending_amendment').$type<PendingPoAmendment>(),
    /** Pass 9, 1.5 (0077): the delivery recorded at site that this order was made from. */
    fromGrnId: uuid('from_grn_id').references((): AnyPgColumn => grns.id),
    /** Pass 9, 1.7 (0078): last sent to the supplier on WhatsApp, and by whom. */
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: uuid('sent_by').references(() => users.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    statusCheck('purchase_orders_status_check', t.status),
    check('purchase_orders_receipt_status_check', sql`${t.receiptStatus} in ('open', 'partial', 'received', 'short_closed')`),
    check('purchase_orders_numbered_check', sql`${t.status} <> 'posted' or ${t.docNo} is not null`),
    check('purchase_orders_short_close_check', sql`(${t.receiptStatus} = 'short_closed') = (${t.shortCloseReason} is not null)`),
    index('purchase_orders_status_idx').on(t.status),
    index('purchase_orders_vendor_idx').on(t.vendorId),
    index('purchase_orders_project_idx').on(t.projectId),
    uniqueIndex('purchase_orders_from_grn_unique').on(t.fromGrnId).where(sql`${t.fromGrnId} is not null and ${t.status} <> 'cancelled'`),
  ],
);
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;

/** A change to an issued order waiting for approval (stored on the order). */
export interface PendingPoAmendment {
  /** Names this change, so a decision on a screen showing an earlier change is refused. */
  id: string;
  reason: string;
  lines: Array<{ lineId?: string; itemId?: string; qty: string; ratePaise: number; gstBps?: number }>;
  proposedBy: string;
  proposedAt: string;
  oldTotalPaise: number;
  newTotalPaise: number;
}

/** Append-only (trigger): each accepted change of an issued order, numbered from 1 per order. */
export const purchaseOrderAmendments = pgTable(
  'purchase_order_amendments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    poId: uuid('po_id')
      .notNull()
      .references(() => purchaseOrders.id),
    amendmentNo: integer('amendment_no').notNull(),
    reason: text('reason').notNull(),
    before: jsonb('before').notNull(),
    after: jsonb('after').notNull(),
    oldTotalPaise: money('old_total_paise'),
    newTotalPaise: money('new_total_paise'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    approvedBy: uuid('approved_by')
      .notNull()
      .references(() => users.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('purchase_order_amendments_po_no_unique').on(t.poId, t.amendmentNo),
    check('purchase_order_amendments_no_check', sql`${t.amendmentNo} >= 1`),
    check('purchase_order_amendments_reason_check', sql`length(trim(${t.reason})) >= 5`),
  ],
);

export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    poId: uuid('po_id')
      .notNull()
      .references(() => purchaseOrders.id),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    description: text('description').notNull(),
    hsnSac: text('hsn_sac'),
    unit: text('unit').notNull(),
    qty: qty('qty').notNull(),
    ratePaise: money('rate_paise'),
    gstBps: integer('gst_bps').notNull(),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
    /** Accepted at site so far (posted GRNs), and refused. */
    receivedQty: qty('received_qty').notNull().default('0'),
    rejectedQty: qty('rejected_qty').notNull().default('0'),
    indentLineId: uuid('indent_line_id').references(() => indentLines.id),
  },
  (t) => [
    unique('purchase_order_lines_po_line_unique').on(t.poId, t.lineNo),
    check('purchase_order_lines_qty_check', sql`${t.qty} > 0 and ${t.receivedQty} >= 0 and ${t.rejectedQty} >= 0`),
    check('purchase_order_lines_rate_check', sql`${t.ratePaise} > 0`),
    index('purchase_order_lines_indent_line_idx').on(t.indentLineId),
  ],
);
export type PurchaseOrderLine = typeof purchaseOrderLines.$inferSelect;

/**
 * Goods receipt at a project site against one issued PO. A draft takes photos; submitting
 * posts it (GRN number, stock movements, the ST journal entry) at once.
 */
export const grns = pgTable(
  'grns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    /** Null while a delivery recorded without an order waits for one (Pass 9, 1.5; 0077). */
    purchaseOrderId: uuid('purchase_order_id').references(() => purchaseOrders.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    vendorId: uuid('vendor_id')
      .notNull()
      .references(() => parties.id),
    // Original creation identity is retained through editing, posting and cancellation.
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    grnDate: date('grn_date').notNull(),
    challanNo: text('challan_no'),
    vehicleNo: text('vehicle_no'),
    notes: text('notes'),
    /** Accepted quantity at PO rates, the value taken into site stock. */
    acceptedValuePaise: money('accepted_value_paise').default(0),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('grns_status_check', sql`${t.status} in ('draft', 'posted', 'cancelled')`),
    // A posted GRN keeps its number when the owner cancels it; a discarded draft never had one.
    check('grns_posted_check', sql`(${t.status} <> 'posted' or ${t.docNo} is not null) and (${t.status} <> 'draft' or ${t.docNo} is null)`),
    check('grns_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} is not null and ${t.requestFingerprint} ~ '^[a-f0-9]{64}$')`),
    uniqueIndex('grns_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    index('grns_po_idx').on(t.purchaseOrderId),
    check('grns_order_needed_check', sql`${t.purchaseOrderId} is not null or ${t.status} in ('draft', 'cancelled')`),
    index('grns_project_idx').on(t.projectId),
  ],
);

export const grnLines = pgTable(
  'grn_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    grnId: uuid('grn_id')
      .notNull()
      .references(() => grns.id),
    lineNo: integer('line_no').notNull(),
    /** Null while the delivery waits for its order (Pass 9, 1.5; 0077). */
    poLineId: uuid('po_line_id').references(() => purchaseOrderLines.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    receivedQty: qty('received_qty').notNull(),
    rejectedQty: qty('rejected_qty').notNull().default('0'),
    rejectReason: text('reject_reason'),
    /** Pass 13, 1.6: what the delivery says about itself, for items that need a certificate. */
    brand: text('brand'),
    grade: text('grade'),
    batch: text('batch'),
    certificateFileId: uuid('certificate_file_id'),
    noCertificateReason: text('no_certificate_reason'),
  },
  (t) => [
    unique('grn_lines_grn_line_unique').on(t.grnId, t.lineNo),
    check('grn_lines_qty_check', sql`${t.receivedQty} >= 0 and ${t.rejectedQty} >= 0 and ${t.rejectedQty} <= ${t.receivedQty}`),
  ],
);

/**
 * Append-only (trigger) site stock ledger per project and item. `qty` is signed (in > 0,
 * out < 0); `value_paise` is signed too, so a balance is a plain sum. Outflows are valued
 * at the project-item weighted average cost.
 */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    date: date('date').notNull(),
    type: text('type', { enum: STOCK_MOVEMENT_TYPES }).notNull(),
    qty: qty('qty').notNull(),
    unitCostPaise: money('unit_cost_paise'),
    valuePaise: money('value_paise'),
    /** The document that moved the stock: grn, issue, ... */
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id'),
    sourceNo: text('source_no'),
    note: text('note'),
    /** An optional operator request identifies one immutable issue and its original intent. */
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    /** An issue to work: the labour contractor who took it; null is direct work (Pass 7, 4.1). */
    contractorId: uuid('contractor_id').references(() => parties.id),
    /** The contractor's work order the material is for (Pass 8, 3.1); the foreign key is in migration 0067. */
    workOrderId: uuid('work_order_id'),
    /** Pass 9, 3.1: the issue slip the movement was issued on (migration 0085). */
    slipId: uuid('slip_id'),
    /** Pass 9, 3.2: the issue a RETURN gives back to stock; the foreign key is in migration 0086. */
    returnsMovementId: uuid('returns_movement_id'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** Pass 12, 3.7 (0147): the trade of the work an issue (or its return) went to; null is "Not assigned". */
    trade: text('trade', { enum: TRADES }),
  },
  (t) => [
    check('stock_movements_trade_check', sql.raw(`"trade" is null or ("trade" in (${TRADES.map((x) => `'${x}'`).join(', ')}) and "type" in ('ISSUE','RETURN'))`)),
    check('stock_movements_contractor_check', sql`${t.contractorId} is null or ${t.type} in ('ISSUE', 'RETURN')`),
    check('stock_movements_work_order_check', sql`${t.workOrderId} is null or ${t.contractorId} is not null`),
    check('stock_movements_type_check', sql`${t.type} in ('GRN_IN', 'ISSUE', 'WASTAGE', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT', 'RETURN', 'OPENING')`),
    check('stock_movements_return_check', sql`(${t.type} = 'RETURN') = (${t.returnsMovementId} is not null)`),
    check('stock_movements_qty_check', sql`${t.qty} <> 0`),
    check('stock_movements_unit_cost_check', sql`${t.unitCostPaise} >= 0`),
    // Review I-4 (migration 0092): a return may carry a request id too.
    check('stock_movements_issue_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} is not null and ${t.requestFingerprint} ~ '^[a-f0-9]{64}$' and ((${t.type} = 'ISSUE' and ${t.sourceType} = 'issue') or (${t.type} = 'RETURN' and ${t.sourceType} = 'return')))`),
    uniqueIndex('stock_movements_issue_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    index('stock_movements_project_item_idx').on(t.projectId, t.itemId),
    index('stock_movements_source_idx').on(t.sourceType, t.sourceId),
    index('stock_movements_slip_idx').on(t.slipId).where(sql`${t.slipId} is not null`),
    index('stock_movements_returns_idx').on(t.returnsMovementId).where(sql`${t.returnsMovementId} is not null`),
  ],
);
