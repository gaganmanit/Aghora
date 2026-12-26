import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { journalEntries, openingBalanceRows } from './accounting.js';
import { users } from './identity.js';
import { parties, projects } from './masters.js';
import { contractorRecoveries } from './inventory.js';
import { dmsDocuments } from './dms.js';
import { items } from './procurement.js';
import { DOC_STATUSES, postedCheckSql } from './vouchers.js';
import { TRADES } from '@aghora/shared';
import { jobLines, jobMeasurements } from './sales.js';

/**
 * Contractors (M8): the contract profile of a contractor party, material norms, rate cards,
 * work orders with scope and milestones, the measurement book and RA bills.
 */

const money = (name: string) => bigint(name, { mode: 'number' }).notNull();
const qty = (name: string) => numeric(name, { precision: 14, scale: 3 });
const dim = (name: string) => numeric(name, { precision: 12, scale: 3 });
const statusCheck = (name: string, col: unknown) =>
  check(name, sql`${col} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`);
const TDS_CHECK = (col: unknown) => sql`${col} is null or ${col} in ('194C-IND', '194C-OTH')`;

/** Contract terms of a contractor party (type contractor), one row per contractor. */
export const contractorProfiles = pgTable(
  'contractor_profiles',
  {
    partyId: uuid('party_id')
      .primaryKey()
      .references(() => parties.id),
    /** sqft_rate (billed on measured work), labour_only (labour supply), or both. */
    model: text('model', { enum: ['sqft_rate', 'labour_only', 'both'] }).notNull(),
    trades: text('trades'),
    /** Pass 12, 4.1 (0154): the trades of the trade list this contractor takes. */
    tradeKeys: text('trade_keys').array().notNull().default(sql`'{}'::text[]`),
    defaultRetentionBps: integer('default_retention_bps').notNull().default(500),
    tdsSection: text('tds_section'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('contractor_profiles_model_check', sql`${t.model} in ('sqft_rate', 'labour_only', 'both')`),
    check('contractor_profiles_retention_check', sql`${t.defaultRetentionBps} between 0 and 10000`),
    check('contractor_profiles_tds_check', TDS_CHECK(t.tdsSection)),
    check('contractor_profiles_trade_keys_check', sql.raw(`"trade_keys" <@ ARRAY[${TRADES.map((x) => `'${x}'`).join(',')}]::text[]`)),
    index('contractor_profiles_trade_keys_idx').using('gin', t.tradeKeys),
  ],
);

/** Material per unit of work (e.g. 0.025 bag cement per sqft of plaster), with a tolerance. */
export const materialNorms = pgTable(
  'material_norms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    activityUom: text('activity_uom').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    qtyPerUnit: qty('qty_per_unit').notNull(),
    tolerancePct: numeric('tolerance_pct', { precision: 5, scale: 2 }).notNull().default('10'),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('material_norms_name_unique').on(t.name),
    check('material_norms_qty_check', sql`${t.qtyPerUnit} > 0`),
    check('material_norms_tolerance_check', sql`${t.tolerancePct} between 0 and 100`),
  ],
);

/** A contractor's item-wise rates from a date. Work orders copy the rates they use. */
export const rateCards = pgTable(
  'rate_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    contractorId: uuid('contractor_id')
      .notNull()
      .references(() => parties.id),
    title: text('title').notNull(),
    validFrom: date('valid_from').notNull(),
    notes: text('notes'),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('rate_cards_contractor_idx').on(t.contractorId)],
);

export const rateCardItems = pgTable(
  'rate_card_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rateCardId: uuid('rate_card_id')
      .notNull()
      .references(() => rateCards.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    uom: text('uom').notNull(),
    measureType: text('measure_type', { enum: ['area', 'volume', 'length', 'count', 'direct'] }).notNull(),
    ratePaise: money('rate_paise'),
    gstBps: integer('gst_bps').notNull(),
    sac: text('sac'),
    normId: uuid('norm_id').references(() => materialNorms.id),
    active: boolean('active').notNull().default(true),
    /** Pass 12, 4.1 (0154): the trade of the work, from the trade list. */
    trade: text('trade', { enum: TRADES }),
  },
  (t) => [
    check('rate_card_items_trade_check', sql.raw(`"trade" is null or "trade" in (${TRADES.map((x) => `'${x}'`).join(',')})`)),
    check('rate_card_items_measure_check', sql`${t.measureType} in ('area', 'volume', 'length', 'count', 'direct')`),
    check('rate_card_items_rate_check', sql`${t.ratePaise} > 0 and ${t.gstBps} between 0 and 10000`),
    index('rate_card_items_card_idx').on(t.rateCardId),
  ],
);

/**
 * A work order to a contractor on a project. Numbered (WO series, its own gapless register,
 * no journal entry) when the owner approves it (status posted = issued). `work_status`
 * follows once issued: open for measurement, or closed.
 */
export const workOrders = pgTable(
  'work_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    contractorId: uuid('contractor_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    rateCardId: uuid('rate_card_id')
      .notNull()
      .references(() => rateCards.id),
    contractModel: text('contract_model', { enum: ['sqft_rate', 'labour_only'] }).notNull(),
    title: text('title').notNull(),
    scope: text('scope'),
    woDate: date('wo_date').notNull(),
    startDate: date('start_date'),
    endDate: date('end_date'),
    retentionBps: integer('retention_bps').notNull(),
    advancePaise: money('advance_paise').default(0),
    advanceRecoveryBps: integer('advance_recovery_bps').notNull().default(0),
    tdsSection: text('tds_section'),
    terms: text('terms'),
    /** Contract value before GST: Σ qty × rate of the scope. */
    valuePaise: money('value_paise'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    workStatus: text('work_status', { enum: ['open', 'closed'] }).notNull().default('open'),
    closeReason: text('close_reason'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** Pass 10, 3.3 (0106): the advance and recoveries outstanding that the owner ticked when closing, and who. */
    closeAckPaise: bigint('close_ack_paise', { mode: 'number' }),
    closeAckBy: uuid('close_ack_by').references(() => users.id),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    statusCheck('work_orders_status_check', t.status),
    check('work_orders_model_check', sql`${t.contractModel} in ('sqft_rate', 'labour_only')`),
    check('work_orders_work_status_check', sql`${t.workStatus} in ('open', 'closed')`),
    check('work_orders_numbered_check', sql`${t.status} <> 'posted' or ${t.docNo} is not null`),
    check('work_orders_closed_check', sql`(${t.workStatus} = 'closed') = (${t.closeReason} is not null)`),
    check('work_orders_close_ack_check', sql`(${t.closeAckPaise} is null) = (${t.closeAckBy} is null) and (${t.closeAckPaise} is null or ${t.closeAckPaise} > 0)`),
    check('work_orders_rates_check', sql`${t.retentionBps} between 0 and 10000 and ${t.advanceRecoveryBps} between 0 and 10000 and ${t.advancePaise} >= 0`),
    check('work_orders_tds_check', TDS_CHECK(t.tdsSection)),
    check('work_orders_dates_check', sql`${t.endDate} is null or ${t.startDate} is null or ${t.endDate} >= ${t.startDate}`),
    index('work_orders_status_idx').on(t.status),
    index('work_orders_contractor_idx').on(t.contractorId),
    index('work_orders_project_idx').on(t.projectId),
  ],
);
export type WorkOrder = typeof workOrders.$inferSelect;

/** Scope line of a work order, priced from the rate card (card rate kept to show an override). */
export const workOrderItems = pgTable(
  'work_order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workOrderId: uuid('work_order_id')
      .notNull()
      .references(() => workOrders.id),
    lineNo: integer('line_no').notNull(),
    rateItemId: uuid('rate_item_id')
      .notNull()
      .references(() => rateCardItems.id),
    description: text('description').notNull(),
    uom: text('uom').notNull(),
    measureType: text('measure_type', { enum: ['area', 'volume', 'length', 'count', 'direct'] }).notNull(),
    qty: qty('qty').notNull(),
    ratePaise: money('rate_paise'),
    cardRatePaise: money('card_rate_paise'),
    gstBps: integer('gst_bps').notNull(),
    sac: text('sac'),
    normId: uuid('norm_id').references(() => materialNorms.id),
    amountPaise: money('amount_paise'),
    /** Pass 12, 4.2 (0155): the works job line this item does, and why his rate is above our cost. */
    jobLineId: uuid('job_line_id').references(() => jobLines.id),
    overCostReason: text('over_cost_reason'),
  },
  (t) => [
    unique('work_order_items_line_unique').on(t.workOrderId, t.lineNo),
    check('work_order_items_over_cost_reason_check', sql`${t.overCostReason} is null or length(btrim(${t.overCostReason})) between 5 and 300`),
    index('work_order_items_job_line_idx').on(t.jobLineId),
    check('work_order_items_qty_check', sql`${t.qty} > 0 and ${t.ratePaise} > 0 and ${t.amountPaise} >= 0`),
  ],
);

/**
 * Pass 11, 3.4 (migration 0124): work on an item done and settled with the contractor before the ERP,
 * once per item, with the signed statement filed in Documents. It counts towards the quantity and
 * progress and is never billed; nothing posts. The TDS deducted on it is kept for the year's total.
 */
export const workOrderItemsBeforeErp = pgTable(
  'work_order_items_before_erp',
  {
    woItemId: uuid('wo_item_id')
      .primaryKey()
      .references(() => workOrderItems.id),
    qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
    settledPaise: bigint('settled_paise', { mode: 'number' }).notNull(),
    tdsPaise: bigint('tds_paise', { mode: 'number' }).notNull().default(0),
    statementDocumentId: uuid('statement_document_id')
      .notNull()
      .references(() => dmsDocuments.id),
    note: text('note'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('work_order_items_before_erp_qty_check', sql`${t.qty} > 0`),
    check('work_order_items_before_erp_paise_check', sql`${t.settledPaise} >= 0 and ${t.tdsPaise} >= 0 and ${t.tdsPaise} <= ${t.settledPaise}`),
  ],
);

export const workOrderMilestones = pgTable(
  'work_order_milestones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workOrderId: uuid('work_order_id')
      .notNull()
      .references(() => workOrders.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    dueDate: date('due_date'),
    shareBps: integer('share_bps'),
    status: text('status', { enum: ['pending', 'achieved'] }).notNull().default('pending'),
    achievedOn: date('achieved_on'),
    achievedBy: uuid('achieved_by').references(() => users.id),
    note: text('note'),
  },
  (t) => [
    unique('work_order_milestones_line_unique').on(t.workOrderId, t.lineNo),
    check('work_order_milestones_status_check', sql`${t.status} in ('pending', 'achieved')`),
    check('work_order_milestones_achieved_check', sql`(${t.status} = 'achieved') = (${t.achievedOn} is not null)`),
  ],
);

/**
 * One measurement-book sheet: measurements of a work order's scope taken on a date. A
 * supervisor records it (photos attached while draft) and submits; an owner or manager who
 * did not record it verifies it (status posted = verified and locked, MB number given).
 * `ra_bill_id` is set while a live RA bill holds it.
 */
export const measurementBooks = pgTable(
  'measurement_books',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    workOrderId: uuid('work_order_id')
      .notNull()
      .references(() => workOrders.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    contractorId: uuid('contractor_id')
      .notNull()
      .references(() => parties.id),
    mbDate: date('mb_date').notNull(),
    notes: text('notes'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    raBillId: uuid('ra_bill_id').references((): AnyPgColumn => raBills.id),
    /** Pass 12, 4.2 (0155): the verified client measurement this book is a copy of. */
    jobMeasurementId: uuid('job_measurement_id').references(() => jobMeasurements.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    statusCheck('measurement_books_status_check', t.status),
    check('measurement_books_numbered_check', sql`${t.status} <> 'posted' or (${t.docNo} is not null and ${t.verifiedAt} is not null)`),
    check('measurement_books_billed_check', sql`${t.raBillId} is null or ${t.status} = 'posted'`),
    index('measurement_books_wo_idx').on(t.workOrderId),
    index('measurement_books_status_idx').on(t.status),
    index('measurement_books_ra_idx').on(t.raBillId),
    uniqueIndex('measurement_books_job_copy_unique').on(t.workOrderId, t.jobMeasurementId).where(sql`${t.jobMeasurementId} is not null and ${t.status} <> 'cancelled'`),
  ],
);

export const measurementLines = pgTable(
  'measurement_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mbId: uuid('mb_id')
      .notNull()
      .references(() => measurementBooks.id),
    lineNo: integer('line_no').notNull(),
    woItemId: uuid('wo_item_id')
      .notNull()
      .references(() => workOrderItems.id),
    location: text('location'),
    description: text('description'),
    nos: dim('nos').notNull().default('1'),
    length: dim('length'),
    breadth: dim('breadth'),
    height: dim('height'),
    /** Signed: a deduction is negative. Computed by the API from nos and the dimensions. */
    qty: qty('qty').notNull(),
    deduction: boolean('deduction').notNull().default(false),
  },
  (t) => [
    unique('measurement_lines_line_unique').on(t.mbId, t.lineNo),
    check('measurement_lines_sign_check', sql`(${t.deduction} and ${t.qty} < 0) or (not ${t.deduction} and ${t.qty} > 0)`),
    index('measurement_lines_item_idx').on(t.woItemId),
  ],
);

/**
 * Running-account bill of a contractor on a work order, built from verified measurements not
 * billed before. Posted on the owner's approval (RA series; `doc_no` is the journal entry's
 * number). One bill per work order may be open (not posted or cancelled) at a time.
 */
export const raBills = pgTable(
  'ra_bills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workOrderId: uuid('work_order_id')
      .notNull()
      .references(() => workOrders.id),
    contractorId: uuid('contractor_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    /** 1st, 2nd, ... running bill of the work order. */
    raSeq: integer('ra_seq').notNull(),
    billDate: date('bill_date').notNull(),
    /** Pass 11, 3.8: the day the books take the bill (the bill date, or the first open day when its month is locked). */
    postingDate: date('posting_date').notNull(),
    fy: text('fy').notNull(),
    contractorBillNo: text('contractor_bill_no'),
    placeOfSupply: text('place_of_supply').notNull(),
    interState: boolean('inter_state').notNull(),
    gstRegistered: boolean('gst_registered').notNull(),
    /** Input tax credit claimable: turnkey (works contract) projects yes, development (unit sale) projects no. */
    itcEligible: boolean('itc_eligible').notNull().default(true),
    retentionBps: integer('retention_bps').notNull(),
    tdsSection: text('tds_section'),
    tdsBps: integer('tds_bps').notNull().default(0),
    /** Gross of the work order's posted bills before this one. */
    previousGrossPaise: money('previous_gross_paise'),
    grossPaise: money('gross_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
    roundOffPaise: money('round_off_paise'),
    totalPaise: money('total_paise'),
    retentionPaise: money('retention_paise'),
    tdsPaise: money('tds_paise'),
    advanceRecoveryPaise: money('advance_recovery_paise'),
    deductionsPaise: money('deductions_paise'),
    netPayablePaise: money('net_payable_paise'),
    notes: text('notes'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    docNo: text('doc_no').unique(),
    journalEntryId: uuid('journal_entry_id')
      .unique()
      .references(() => journalEntries.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    statusCheck('ra_bills_status_check', t.status),
    check('ra_bills_posted_check', postedCheckSql(t)),
    check('ra_bills_tds_check', TDS_CHECK(t.tdsSection)),
    check('ra_bills_amounts_check', sql`${t.grossPaise} > 0 and ${t.netPayablePaise} >= 0 and ${t.retentionPaise} >= 0 and ${t.advanceRecoveryPaise} >= 0 and ${t.deductionsPaise} >= 0`),
    uniqueIndex('ra_bills_one_open_per_wo').on(t.workOrderId).where(sql`${t.status} in ('draft', 'submitted', 'verified')`),
    index('ra_bills_status_idx').on(t.status),
    index('ra_bills_contractor_idx').on(t.contractorId),
    index('ra_bills_wo_idx').on(t.workOrderId),
    check('ra_bills_posting_date_check', sql`${t.postingDate} >= ${t.billDate}`),
    index('ra_bills_posting_date_idx').on(t.postingDate),
  ],
);
export type RaBill = typeof raBills.$inferSelect;

export const raBillLines = pgTable(
  'ra_bill_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    raBillId: uuid('ra_bill_id')
      .notNull()
      .references(() => raBills.id),
    lineNo: integer('line_no').notNull(),
    woItemId: uuid('wo_item_id')
      .notNull()
      .references(() => workOrderItems.id),
    description: text('description').notNull(),
    uom: text('uom').notNull(),
    ratePaise: money('rate_paise'),
    gstBps: integer('gst_bps').notNull(),
    /** Quantity billed on the work order's posted bills before this one. */
    prevQty: qty('prev_qty').notNull(),
    thisQty: qty('this_qty').notNull(),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
  },
  (t) => [unique('ra_bill_lines_line_unique').on(t.raBillId, t.lineNo), check('ra_bill_lines_qty_check', sql`${t.thisQty} > 0 and ${t.prevQty} >= 0`)],
);

export const raBillDeductions = pgTable(
  'ra_bill_deductions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    raBillId: uuid('ra_bill_id')
      .notNull()
      .references(() => raBills.id),
    lineNo: integer('line_no').notNull(),
    kind: text('kind', { enum: ['wastage', 'excess_material', 'penalty', 'other'] }).notNull(),
    reason: text('reason').notNull(),
    amountPaise: money('amount_paise'),
    /** The site's contractor recovery (wastage or lost tool) this line deducts; null for a line typed by hand. */
    recoveryId: uuid('recovery_id').references(() => contractorRecoveries.id),
  },
  (t) => [
    unique('ra_bill_deductions_line_unique').on(t.raBillId, t.lineNo),
    index('ra_bill_deductions_recovery_idx').on(t.recoveryId),
    check('ra_bill_deductions_kind_check', sql`${t.kind} in ('wastage', 'excess_material', 'penalty', 'other')`),
    check('ra_bill_deductions_amount_check', sql`${t.amountPaise} > 0`),
  ],
);

/**
 * A variation of an issued, open work order (Pass 7, 4.3): extra items or changed quantities with
 * a reason, approved like the order. Numbered per order; on approval its lines change the order's
 * items, each keeping the quantity it replaced (prev_qty).
 */
export const workOrderVariations = pgTable(
  'work_order_variations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workOrderId: uuid('work_order_id')
      .notNull()
      .references(() => workOrders.id),
    variationNo: integer('variation_no').notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    docNo: text('doc_no').unique(),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('work_order_variations_no_unique').on(t.workOrderId, t.variationNo),
    check('work_order_variations_no_check', sql`${t.variationNo} >= 1`),
    check('work_order_variations_reason_check', sql`length(trim(${t.reason})) >= 5`),
    statusCheck('work_order_variations_status_check', t.status),
    check('work_order_variations_posted_check', sql`(${t.status} = 'posted') = (${t.docNo} is not null)`),
    index('work_order_variations_wo_idx').on(t.workOrderId),
  ],
);

/** A line of a variation: a changed quantity of an order item, or a new item from the order's rate card. */
export const workOrderVariationLines = pgTable(
  'work_order_variation_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    variationId: uuid('variation_id')
      .notNull()
      .references(() => workOrderVariations.id),
    lineNo: integer('line_no').notNull(),
    woItemId: uuid('wo_item_id').references(() => workOrderItems.id),
    rateItemId: uuid('rate_item_id').references(() => rateCardItems.id),
    description: text('description').notNull(),
    unit: text('unit').notNull(),
    qty: qty('qty').notNull(),
    ratePaise: money('rate_paise'),
    prevQty: qty('prev_qty'),
    newItemId: uuid('new_item_id').references(() => workOrderItems.id),
  },
  (t) => [
    unique('work_order_variation_lines_line_unique').on(t.variationId, t.lineNo),
    check('work_order_variation_lines_qty_check', sql`${t.qty} > 0 and ${t.ratePaise} > 0`),
    check('work_order_variation_lines_kind_check', sql`(${t.woItemId} is null) <> (${t.rateItemId} is null)`),
  ],
);

/** Pass 9, 3.5 (0088): whether the 1% construction cess applies to a project. A status only; nothing is posted. */
export const PROJECT_CESS_STATUSES = ['applies', 'exempt', 'ca_to_confirm'] as const;
export const projectCess = pgTable(
  'project_cess',
  {
    projectId: uuid('project_id')
      .primaryKey()
      .references(() => projects.id),
    status: text('status', { enum: PROJECT_CESS_STATUSES }).notNull().default('ca_to_confirm'),
    reason: text('reason'),
    rateBps: integer('rate_bps').notNull().default(100),
    updatedBy: uuid('updated_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('project_cess_status_check', sql`${t.status} in ('applies', 'exempt', 'ca_to_confirm')`),
    check('project_cess_exempt_reason_check', sql`${t.status} <> 'exempt' or length(btrim(coalesce(${t.reason}, ''))) > 0`),
    check('project_cess_rate_check', sql`${t.rateBps} between 0 and 10000`),
  ],
);

/**
 * Pass 12, 4.3 (0156): an advance of the posted opening (1140, the contractor, this site or none)
 * applied to one work order: it counts as agreed and paid on the order and is recovered from its RA
 * bills, at the order's share or, when the order has none, at `recovery_bps`.
 */
export const workOrderOpeningAdvances = pgTable(
  'work_order_opening_advances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workOrderId: uuid('work_order_id')
      .notNull()
      .references(() => workOrders.id),
    openingRowId: uuid('opening_row_id')
      .notNull()
      .references(() => openingBalanceRows.id),
    amountPaise: money('amount_paise'),
    recoveryBps: integer('recovery_bps').notNull(),
    appliedBy: uuid('applied_by')
      .notNull()
      .references(() => users.id),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('work_order_opening_advances_amount_check', sql`${t.amountPaise} > 0 and ${t.recoveryBps} between 1 and 10000`),
    index('work_order_opening_advances_order_idx').on(t.workOrderId),
    index('work_order_opening_advances_row_idx').on(t.openingRowId),
  ],
);
