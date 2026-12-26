import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { journalEntries, openingBalances } from './accounting.js';
import { purchaseBills } from './bills.js';
import { users } from './identity.js';
import { parties, projects } from './masters.js';
import { items, purchaseOrders } from './procurement.js';
import { DOC_STATUSES, vouchers } from './vouchers.js';

const money = (name: string) => bigint(name, { mode: 'number' }).notNull();
const qty = (name: string) => numeric(name, { precision: 14, scale: 3 });
const at = (name: string) => timestamp(name, { withTimezone: true });
const siteStatusCheck = (name: string, col: unknown) => check(name, sql`${col} in ('draft', 'submitted', 'posted', 'cancelled')`);
/** Numbered on the first submit; a discarded draft keeps none. */
const numberedCheck = (name: string, t: { status: unknown; docNo: unknown }) =>
  check(name, sql`${t.status} in ('draft', 'cancelled') or ${t.docNo} is not null`);

export const WASTAGE_REASONS = ['transit_damage', 'handling', 'rework', 'theft', 'expiry'] as const;
export const RECOVERY_STATUSES = ['open', 'recovered', 'waived'] as const;
export const RECOVERY_SOURCES = ['wastage', 'asset_writeoff'] as const;
export const ASSET_CATEGORIES = ['tool', 'machinery'] as const;
export const ASSET_CONDITIONS = ['active', 'under_repair', 'damaged', 'written_off'] as const;
export const CUSTODIAN_TYPES = ['user', 'contractor'] as const;
export const ASSET_SOURCES = ['site_stock', 'direct'] as const;
export const ASSET_EVENTS = ['register', 'transfer', 'custody', 'condition', 'verify', 'write_off'] as const;
export const WRITEOFF_REASONS = ['lost', 'stolen', 'damaged_beyond_repair', 'scrapped'] as const;

/**
 * Physical stock audit of one site as of a date. Draft while counting; submitted for
 * approval (SAU number, variances worked out, lines beyond the tolerance flagged); approval
 * posts ADJUSTMENT movements and an ST entry against 5620 Stock Audit Variance.
 */
export const stockAudits = pgTable(
  'stock_audits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    auditDate: date('audit_date').notNull(),
    note: text('note'),
    /** Setting `stock_audit.tolerance_pct` when submitted. */
    tolerancePct: doublePrecision('tolerance_pct'),
    flaggedCount: integer('flagged_count').notNull().default(0),
    /** Shortage and excess at cost (positive paise), estimated on submit, final on approval. */
    shortagePaise: money('shortage_paise').default(0),
    excessPaise: money('excess_paise').default(0),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    postedAt: at('posted_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    siteStatusCheck('stock_audits_status_check', t.status),
    numberedCheck('stock_audits_numbered_check', t),
    check('stock_audits_value_check', sql`${t.shortagePaise} >= 0 and ${t.excessPaise} >= 0`),
    index('stock_audits_project_idx').on(t.projectId),
  ],
);

export const stockAuditLines = pgTable(
  'stock_audit_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => stockAudits.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    /** Book quantity as of the audit date (refreshed on save, submit and approval). */
    bookQty: qty('book_qty').notNull(),
    countedQty: qty('counted_qty'),
    remark: text('remark'),
    flagged: boolean('flagged').notNull().default(false),
    /** At approval: the cost used and the signed value of the adjustment. */
    unitCostPaise: bigint('unit_cost_paise', { mode: 'number' }),
    varianceValuePaise: bigint('variance_value_paise', { mode: 'number' }),
  },
  (t) => [
    unique('stock_audit_lines_audit_item_unique').on(t.auditId, t.itemId),
    check('stock_audit_lines_counted_check', sql`${t.countedQty} is null or ${t.countedQty} >= 0`),
  ],
);

/** Material sent from one site to another, valued at the sending site's weighted average cost. */
export const stockTransfers = pgTable(
  'stock_transfers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    fromProjectId: uuid('from_project_id')
      .notNull()
      .references(() => projects.id),
    toProjectId: uuid('to_project_id')
      .notNull()
      .references(() => projects.id),
    transferDate: date('transfer_date').notNull(),
    vehicleNo: text('vehicle_no'),
    note: text('note'),
    valuePaise: money('value_paise').default(0),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    postedAt: at('posted_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    siteStatusCheck('stock_transfers_status_check', t.status),
    numberedCheck('stock_transfers_numbered_check', t),
    check('stock_transfers_sites_check', sql`${t.fromProjectId} <> ${t.toProjectId}`),
    check('stock_transfers_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} is not null and ${t.requestFingerprint} ~ '^[a-f0-9]{64}$')`),
    uniqueIndex('stock_transfers_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    index('stock_transfers_from_idx').on(t.fromProjectId),
    index('stock_transfers_to_idx').on(t.toProjectId),
  ],
);

export const stockTransferLines = pgTable(
  'stock_transfer_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    transferId: uuid('transfer_id')
      .notNull()
      .references(() => stockTransfers.id),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    qty: qty('qty').notNull(),
    unitCostPaise: bigint('unit_cost_paise', { mode: 'number' }),
    valuePaise: bigint('value_paise', { mode: 'number' }),
  },
  (t) => [unique('stock_transfer_lines_line_unique').on(t.transferId, t.lineNo), check('stock_transfer_lines_qty_check', sql`${t.qty} > 0`)],
);

/**
 * Material wasted, broken or spoilt at site. A photo is required to submit; approval
 * takes it out of site stock (WASTAGE) and posts Dr 5610 Material Wastage, Cr 1195 Site Stock;
 * when a contractor is named, a recovery against them is opened.
 */
export const wastageLogs = pgTable(
  'wastage_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    wastageDate: date('wastage_date').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    qty: qty('qty').notNull(),
    reason: text('reason', { enum: WASTAGE_REASONS }).notNull(),
    note: text('note').notNull(),
    contractorId: uuid('contractor_id').references(() => parties.id),
    unitCostPaise: bigint('unit_cost_paise', { mode: 'number' }),
    valuePaise: bigint('value_paise', { mode: 'number' }),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    postedAt: at('posted_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    siteStatusCheck('wastage_logs_status_check', t.status),
    numberedCheck('wastage_logs_numbered_check', t),
    check('wastage_logs_reason_check', sql`${t.reason} in ('transit_damage', 'handling', 'rework', 'theft', 'expiry')`),
    check('wastage_logs_qty_check', sql`${t.qty} > 0`),
    index('wastage_logs_project_idx').on(t.projectId),
    index('wastage_logs_contractor_idx').on(t.contractorId),
  ],
);

/**
 * What a contractor owes back for wastage or a lost tool, until an RA bill deducts it
 * (`recovered`, with the bill's reference) or the owner waives it.
 */
export const contractorRecoveries = pgTable(
  'contractor_recoveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    contractorId: uuid('contractor_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    sourceType: text('source_type', { enum: RECOVERY_SOURCES }).notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceNo: text('source_no').notNull(),
    description: text('description').notNull(),
    amountPaise: money('amount_paise'),
    status: text('status', { enum: RECOVERY_STATUSES }).notNull().default('open'),
    raBillRef: text('ra_bill_ref'),
    raBillId: uuid('ra_bill_id'),
    /** Settled outside an RA bill: the posted receipt or journal voucher that credits 5310. */
    voucherId: uuid('voucher_id').references(() => vouchers.id),
    recoveredOn: date('recovered_on'),
    waiveReason: text('waive_reason'),
    settledBy: uuid('settled_by').references(() => users.id),
    settledAt: at('settled_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('contractor_recoveries_source_unique').on(t.sourceType, t.sourceId),
    check('contractor_recoveries_status_check', sql`${t.status} in ('open', 'recovered', 'waived')`),
    check('contractor_recoveries_source_check', sql`${t.sourceType} in ('wastage', 'asset_writeoff')`),
    check('contractor_recoveries_amount_check', sql`${t.amountPaise} > 0`),
    check('contractor_recoveries_recovered_check', sql`(${t.status} = 'recovered') = (${t.raBillRef} is not null and ${t.recoveredOn} is not null)`),
    check('contractor_recoveries_waived_check', sql`(${t.status} = 'waived') = (${t.waiveReason} is not null)`),
    index('contractor_recoveries_contractor_idx').on(t.contractorId, t.status),
  ],
);

/**
 * Site asset register: machinery and reusable tools, by tag or batch ID (a batch holds
 * `qty` identical pieces). `cost_paise` is the book cost of the pieces still held; capitalised
 * assets sit in 1210 / 1220, the rest were charged to the project when taken into use.
 */
export const siteAssets = pgTable(
  'site_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tag: text('tag').notNull().unique(),
    name: text('name').notNull(),
    category: text('category', { enum: ASSET_CATEGORIES }).notNull(),
    itemId: uuid('item_id').references(() => items.id),
    makeModel: text('make_model'),
    serialNo: text('serial_no'),
    qty: integer('qty').notNull(),
    originalQty: integer('original_qty').notNull(),
    costPaise: money('cost_paise'),
    originalCostPaise: money('original_cost_paise'),
    capitalised: boolean('capitalised').notNull(),
    /**
     * The cost is carried in 1210 / 1220: posted there from site stock, billed to that ledger on
     * the linked purchase bill, or (bought before the ERP) in its opening balance. Only then does
     * a write-off credit the asset ledger; otherwise the cost was expensed and the write-off only
     * takes the pieces off the register.
     */
    costInBooks: boolean('cost_in_books').notNull().default(false),
    source: text('source', { enum: ASSET_SOURCES }).notNull(),
    acquiredOn: date('acquired_on').notNull(),
    purchaseOrderId: uuid('purchase_order_id').references(() => purchaseOrders.id),
    purchaseBillId: uuid('purchase_bill_id').references(() => purchaseBills.id),
    purchaseRef: text('purchase_ref'),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    /** Opaque generation rotated by each site transfer; NULL is the initial legacy generation. */
    transferRevision: uuid('transfer_revision'),
    custodianType: text('custodian_type', { enum: CUSTODIAN_TYPES }).notNull(),
    custodianUserId: uuid('custodian_user_id').references(() => users.id),
    custodianContractorId: uuid('custodian_contractor_id').references(() => parties.id),
    condition: text('condition', { enum: ASSET_CONDITIONS }).notNull().default('active'),
    lastVerifiedOn: date('last_verified_on'),
    notes: text('notes'),
    /** The entry that took it out of site stock (assets registered from stock). */
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    /** Pass 11, 3.2 (migration 0123): the opening that registered it (a tool or machine owned before the ERP). */
    openingId: uuid('opening_id').references(() => openingBalances.id),
  },
  (t) => [
    check('site_assets_category_check', sql`${t.category} in ('tool', 'machinery')`),
    check('site_assets_condition_check', sql`${t.condition} in ('active', 'under_repair', 'damaged', 'written_off')`),
    check('site_assets_source_check', sql`${t.source} in ('site_stock', 'direct')`),
    check(
      'site_assets_custodian_check',
      sql`(${t.custodianType} = 'user' and ${t.custodianUserId} is not null and ${t.custodianContractorId} is null) or (${t.custodianType} = 'contractor' and ${t.custodianContractorId} is not null and ${t.custodianUserId} is null)`,
    ),
    check('site_assets_qty_check', sql`${t.qty} >= 0 and ${t.qty} <= ${t.originalQty} and ${t.originalQty} >= 1`),
    check('site_assets_cost_check', sql`${t.costPaise} >= 0 and ${t.costPaise} <= ${t.originalCostPaise}`),
    check('site_assets_written_off_check', sql`(${t.condition} = 'written_off') = (${t.qty} = 0)`),
    index('site_assets_project_idx').on(t.projectId),
    index('site_assets_opening_idx').on(t.openingId).where(sql`${t.openingId} is not null`),
  ],
);

/** Append-only (trigger) history of an asset: registered, moved, handed over, repaired, checked, written off. */
export const siteAssetEvents = pgTable(
  'site_asset_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => siteAssets.id),
    event: text('event', { enum: ASSET_EVENTS }).notNull(),
    date: date('date').notNull(),
    fromProjectId: uuid('from_project_id').references(() => projects.id),
    toProjectId: uuid('to_project_id').references(() => projects.id),
    /** Custodian names as they were ("Ramesh (supervisor)", "Ram Civil Works"). */
    fromCustodian: text('from_custodian'),
    toCustodian: text('to_custodian'),
    fromCondition: text('from_condition'),
    toCondition: text('to_condition'),
    qty: integer('qty'),
    note: text('note'),
    /** The check-in or write-off behind the event. */
    sourceId: uuid('source_id'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('site_asset_events_event_check', sql`${t.event} in ('register', 'transfer', 'custody', 'condition', 'verify', 'write_off')`),
    index('site_asset_events_asset_idx').on(t.assetId),
  ],
);

/** A physical check-in of an asset at site: draft while the photo uploads; recorded (posted) once checked. */
export const assetVerifications = pgTable(
  'asset_verifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => siteAssets.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    /** Transfer generation observed when this site check-in was started. */
    transferRevision: uuid('transfer_revision'),
    foundQty: integer('found_qty').notNull(),
    condition: text('condition', { enum: ASSET_CONDITIONS }).notNull(),
    note: text('note'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    accuracyM: doublePrecision('accuracy_m'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    recordedAt: at('recorded_at'),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('asset_verifications_status_check', sql`${t.status} in ('draft', 'posted', 'cancelled')`),
    check('asset_verifications_recorded_check', sql`(${t.status} = 'posted') = (${t.recordedAt} is not null)`),
    check('asset_verifications_found_check', sql`${t.foundQty} >= 0`),
    index('asset_verifications_asset_idx').on(t.assetId),
  ],
);

/**
 * Write-off of some or all pieces of an asset (lost, stolen, scrapped). Approval reduces the
 * register and, for a capitalised asset, posts its book value to 5640 Loss on Assets Written Off.
 */
export const assetWriteoffs = pgTable(
  'asset_writeoffs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => siteAssets.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    /** Transfer generation to which the original loss evidence belongs. */
    transferRevision: uuid('transfer_revision'),
    writeoffDate: date('writeoff_date').notNull(),
    qty: integer('qty').notNull(),
    reason: text('reason', { enum: WRITEOFF_REASONS }).notNull(),
    note: text('note').notNull(),
    contractorId: uuid('contractor_id').references(() => parties.id),
    valuePaise: bigint('value_paise', { mode: 'number' }),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    postedAt: at('posted_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    siteStatusCheck('asset_writeoffs_status_check', t.status),
    numberedCheck('asset_writeoffs_numbered_check', t),
    check('asset_writeoffs_reason_check', sql`${t.reason} in ('lost', 'stolen', 'damaged_beyond_repair', 'scrapped')`),
    check('asset_writeoffs_qty_check', sql`${t.qty} >= 1`),
    index('asset_writeoffs_asset_idx').on(t.assetId),
  ],
);

/** Machinery or shuttering hired for a site (Pass 7, 4.2): the charge runs from on-hire to off-hire, both days counted. */
export const equipmentHires = pgTable(
  'equipment_hires',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    description: text('description').notNull(),
    qty: qty('qty').notNull().default('1'),
    /** Null until the office enters it (a supervisor records a hire without a rate; Pass 7 review I-9). */
    ratePaise: bigint('rate_paise', { mode: 'number' }),
    ratePer: text('rate_per', { enum: ['day', 'month', 'hour', 'trip'] }),
    onHire: date('on_hire').notNull(),
    offHire: date('off_hire'),
    /** Pass 10, 3.2: when the hire is expected back (0105); the hire_overdue ticket watches it. */
    expectedOffHire: date('expected_off_hire'),
    note: text('note'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('equipment_hires_expected_off_check', sql`${t.expectedOffHire} is null or ${t.expectedOffHire} >= ${t.onHire}`),
    check('equipment_hires_description_check', sql`length(trim(${t.description})) >= 2`),
    check('equipment_hires_qty_check', sql`${t.qty} > 0`),
    check('equipment_hires_rate_check', sql`${t.ratePaise} is null or ${t.ratePaise} > 0`),
    check('equipment_hires_rate_basis_check', sql`${t.ratePaise} is null or ${t.ratePer} is not null`),
    check('equipment_hires_rate_per_check', sql`${t.ratePer} in ('day', 'month', 'hour', 'trip')`),
    check('equipment_hires_dates_check', sql`${t.offHire} is null or ${t.offHire} >= ${t.onHire}`),
    index('equipment_hires_project_idx').on(t.projectId),
  ],
);

/**
 * Pass 13, 1.4: a day's reading on a hire by the hour (meter start and end) or by the trip
 * (trips). One per hire per day; idle hours are kept but not taken off the charge.
 */
export const hireMeterLogs = pgTable(
  'hire_meter_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    hireId: uuid('hire_id')
      .notNull()
      .references(() => equipmentHires.id),
    date: date('date').notNull(),
    meterStart: numeric('meter_start', { precision: 12, scale: 1 }),
    meterEnd: numeric('meter_end', { precision: 12, scale: 1 }),
    trips: integer('trips'),
    idleHours: numeric('idle_hours', { precision: 6, scale: 1 }),
    note: text('note'),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'hire_meter_logs_reading_check',
      sql`((${t.meterStart} is not null and ${t.meterEnd} is not null and ${t.meterEnd} >= ${t.meterStart}) and ${t.trips} is null) or (${t.meterStart} is null and ${t.meterEnd} is null and ${t.trips} > 0)`,
    ),
    check('hire_meter_logs_idle_check', sql`${t.idleHours} is null or ${t.idleHours} >= 0`),
    check('hire_meter_logs_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
    uniqueIndex('hire_meter_logs_day_unique').on(t.hireId, t.date),
    uniqueIndex('hire_meter_logs_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
  ],
);

/** A posted hire bill linked to the hire it is for, with the part of the bill for this hire (Pass 8, 3.3). */
export const equipmentHireBills = pgTable(
  'equipment_hire_bills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    hireId: uuid('hire_id')
      .notNull()
      .references(() => equipmentHires.id),
    purchaseBillId: uuid('purchase_bill_id')
      .notNull()
      .references(() => purchaseBills.id),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('equipment_hire_bills_amount_check', sql`${t.amountPaise} > 0`),
    unique('equipment_hire_bills_unique').on(t.hireId, t.purchaseBillId),
    index('equipment_hire_bills_bill_idx').on(t.purchaseBillId),
  ],
);
