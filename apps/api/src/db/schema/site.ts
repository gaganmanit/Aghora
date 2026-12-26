import { sql } from 'drizzle-orm';
import { TRADES } from '@aghora/shared';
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
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { materialNorms, workOrderItems } from './contracts.js';
import { users } from './identity.js';
import { parties, projects } from './masters.js';
import { items } from './procurement.js';
import { jobLines } from './sales.js';
import { DOC_STATUSES, postedCheckSql, vouchers } from './vouchers.js';
import { accounts, journalEntries } from './accounting.js';

/**
 * Site execution (M10, M9 depth): project tasks for attendance, the attendance day record
 * (group photo), daily progress reports and the contractor daily alignment.
 */

const qty = (name: string) => numeric(name, { precision: 14, scale: 3 });

/** A project's task / BOQ activity list ("Block A 2F slab shuttering"); attendance is tagged to one. */
export const projectTasks = pgTable(
  'project_tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    code: text('code'),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** Pass 12, 3.5 (0147): the trade of the work; a works job's trades get a task each (ensureTradeTasks). */
    trade: text('trade', { enum: TRADES }),
  },
  (t) => [
    unique('project_tasks_name_unique').on(t.projectId, t.name),
    index('project_tasks_project_idx').on(t.projectId),
    check('project_tasks_trade_check', sql.raw(`"trade" is null or "trade" in (${TRADES.map((x) => `'${x}'`).join(', ')})`)),
  ],
);

/**
 * One project's attendance day: holds the group photo (attachments, doc type attendance_day)
 * and where the phone was when it was taken. Not a workflow document; it reads as locked
 * (posted) once older than the supervisors' back-dating window.
 */
export const attendanceDays = pgTable(
  'attendance_days',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    date: date('date').notNull(),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    distanceM: integer('distance_m'),
    outsideGeofence: boolean('outside_geofence').notNull().default(false),
    note: text('note'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    docNo: text('doc_no'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('attendance_days_project_date_unique').on(t.projectId, t.date), check('attendance_days_status_check', sql`${t.status} = 'draft'`)],
);

/**
 * Daily progress report of a site. Numbered (DPR series) when first submitted; an owner or
 * manager who did not write it reviews it (status posted = reviewed). One live report per
 * project and day.
 */
export const dailyReports = pgTable(
  'daily_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    reportDate: date('report_date').notNull(),
    weather: text('weather').notNull(),
    weatherNote: text('weather_note'),
    machinery: text('machinery'),
    notes: text('notes'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    /** Pass 13, 1.1 (0160): the outbox's request id and a fingerprint of what it sent; a resend returns this report. */
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
  },
  (t) => [
    check('daily_reports_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
    uniqueIndex('daily_reports_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    check('daily_reports_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('daily_reports_numbered_check', sql`${t.status} in ('draft', 'cancelled') or ${t.docNo} is not null`),
    check('daily_reports_weather_check', sql`${t.weather} in ('clear', 'hot', 'cloudy', 'light_rain', 'heavy_rain', 'cold', 'windy')`),
    uniqueIndex('daily_reports_project_date_unique').on(t.projectId, t.reportDate).where(sql`${t.status} <> 'cancelled'`),
    index('daily_reports_date_idx').on(t.reportDate),
  ],
);

/** Headcount by trade: contractor rows as entered; direct rows taken from attendance when submitted. */
export const dprManpower = pgTable(
  'dpr_manpower',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dprId: uuid('dpr_id')
      .notNull()
      .references(() => dailyReports.id),
    lineNo: integer('line_no').notNull(),
    source: text('source', { enum: ['direct', 'contractor'] }).notNull(),
    contractorId: uuid('contractor_id').references(() => parties.id),
    trade: text('trade').notNull(),
    headcount: integer('headcount').notNull(),
    note: text('note'),
  },
  (t) => [
    unique('dpr_manpower_line_unique').on(t.dprId, t.lineNo),
    check('dpr_manpower_source_check', sql`(${t.source} = 'contractor') = (${t.contractorId} is not null) and ${t.source} in ('direct', 'contractor')`),
    check('dpr_manpower_headcount_check', sql`${t.headcount} > 0`),
  ],
);

export const dprWork = pgTable(
  'dpr_work',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dprId: uuid('dpr_id')
      .notNull()
      .references(() => dailyReports.id),
    lineNo: integer('line_no').notNull(),
    activity: text('activity').notNull(),
    location: text('location'),
    qty: qty('qty'),
    uom: text('uom'),
    pctComplete: integer('pct_complete'),
    woItemId: uuid('wo_item_id').references(() => workOrderItems.id),
    contractorId: uuid('contractor_id').references(() => parties.id),
    normId: uuid('norm_id').references(() => materialNorms.id),
    /** Pass 12, 1.7: the job line this work is against (a rough guide; billing reads only measurements). */
    jobLineId: uuid('job_line_id').references(() => jobLines.id),
  },
  (t) => [
    unique('dpr_work_line_unique').on(t.dprId, t.lineNo),
    check('dpr_work_pct_check', sql`${t.pctComplete} is null or ${t.pctComplete} between 0 and 100`),
    check('dpr_work_qty_check', sql`(${t.qty} is null) = (${t.uom} is null) and (${t.qty} is null or ${t.qty} > 0)`),
    index('dpr_work_wo_item_idx').on(t.woItemId),
  ],
);

/** Material issued that day, allocated to a contractor (null: direct work). */
export const dprMaterials = pgTable(
  'dpr_materials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dprId: uuid('dpr_id')
      .notNull()
      .references(() => dailyReports.id),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    qty: qty('qty').notNull(),
    contractorId: uuid('contractor_id').references(() => parties.id),
    /** The contractor's work order the material was for (Pass 8, 3.1); null on older rows. */
    workOrderId: uuid('work_order_id'),
    note: text('note'),
  },
  (t) => [unique('dpr_materials_line_unique').on(t.dprId, t.lineNo), check('dpr_materials_qty_check', sql`${t.qty} > 0`)],
);

/** Blockers / hindrances; open until resolved (by the office or the site). */
export const dprHindrances = pgTable(
  'dpr_hindrances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dprId: uuid('dpr_id')
      .notNull()
      .references(() => dailyReports.id),
    lineNo: integer('line_no').notNull(),
    category: text('category').notNull(),
    description: text('description').notNull(),
    hoursLost: numeric('hours_lost', { precision: 4, scale: 1 }),
    status: text('status', { enum: ['open', 'resolved'] }).notNull().default('open'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolutionNote: text('resolution_note'),
  },
  (t) => [
    unique('dpr_hindrances_line_unique').on(t.dprId, t.lineNo),
    check('dpr_hindrances_status_check', sql`${t.status} in ('open', 'resolved') and (${t.status} = 'resolved') = (${t.resolvedAt} is not null)`),
    check(
      'dpr_hindrances_category_check',
      sql`${t.category} in ('material', 'labour', 'weather', 'drawing', 'client', 'equipment', 'payment', 'other')`,
    ),
  ],
);

/** The contractor daily alignment worked out when the report is submitted (see shared alignDay). */
export const dprAlignments = pgTable(
  'dpr_alignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    dprId: uuid('dpr_id')
      .notNull()
      .references(() => dailyReports.id),
    contractorId: uuid('contractor_id').references(() => parties.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    normNames: text('norm_names'),
    workQty: qty('work_qty').notNull(),
    expectedQty: qty('expected_qty').notNull(),
    actualQty: qty('actual_qty').notNull(),
    varianceBps: integer('variance_bps'),
    toleranceBps: integer('tolerance_bps').notNull(),
    flag: text('flag', { enum: ['ok', 'over', 'under', 'no_issue'] }).notNull(),
  },
  (t) => [
    check('dpr_alignments_flag_check', sql`${t.flag} in ('ok', 'over', 'under', 'no_issue')`),
    index('dpr_alignments_dpr_idx').on(t.dprId),
  ],
);

/**
 * Pass 8, 3.7: cash paid out at a site from its imprest (1160): a spend to a head, or kharchi
 * (an advance) to a labourer. Recorded on the phone, checked and approved like a voucher; the
 * approval posts it and its number is the journal entry's.
 */
export const siteCashEntries = pgTable(
  'site_cash_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    date: date('date').notNull(),
    kind: text('kind', { enum: ['spend', 'kharchi'] }).notNull(),
    accountId: uuid('account_id').references(() => accounts.id),
    labourPartyId: uuid('labour_party_id').references(() => parties.id),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    note: text('note'),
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
    /** Pass 12, 3.8 (0147): what a spend bought, and for which trade; no stock movement, no journal line. */
    trade: text('trade', { enum: TRADES }),
    itemId: uuid('item_id').references(() => items.id),
    itemQty: numeric('item_qty', { precision: 14, scale: 3 }),
    /** Pass 13, 1.1 (0160): the outbox's request id and a fingerprint of what it sent; a resend returns this entry. */
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    /** Pass 13, 1.2 (0161): paid from the site's cash, or from the supervisor's own UPI (a spend, with the UTR). */
    paidFrom: text('paid_from', { enum: ['site_cash', 'own_upi'] }).notNull().default('site_cash'),
    upiRef: text('upi_ref'),
    /** Pass 13, 1.2: the payment voucher that repays an own-UPI spend; it is repaid once that voucher posts. */
    repaidByVoucherId: uuid('repaid_by_voucher_id').references(() => vouchers.id),
  },
  (t) => [
    check('site_cash_entries_paid_from_check', sql`${t.paidFrom} in ('site_cash', 'own_upi') and (${t.paidFrom} = 'site_cash' or (${t.kind} = 'spend' and ${t.upiRef} is not null)) and (${t.repaidByVoucherId} is null or ${t.paidFrom} = 'own_upi')`),
    index('site_cash_entries_own_upi_idx').on(t.createdBy).where(sql`${t.paidFrom} = 'own_upi'`),
    check('site_cash_entries_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
    uniqueIndex('site_cash_entries_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    check('site_cash_entries_trade_check', sql.raw(`"trade" is null or "trade" in (${TRADES.map((x) => `'${x}'`).join(', ')})`)),
    check('site_cash_entries_item_check', sql`((${t.itemId} is null) = (${t.itemQty} is null)) and (${t.itemQty} is null or ${t.itemQty} > 0) and (${t.itemId} is null or ${t.kind} = 'spend')`),
    check('site_cash_entries_kind_check', sql`${t.kind} in ('spend', 'kharchi')`),
    check('site_cash_entries_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('site_cash_entries_amount_check', sql`${t.amountPaise} > 0`),
    check('site_cash_entries_spend_check', sql`(${t.kind} = 'spend') = (${t.accountId} is not null)`),
    check('site_cash_entries_kharchi_check', sql`(${t.kind} = 'kharchi') = (${t.labourPartyId} is not null)`),
    check('site_cash_entries_posted_check', postedCheckSql(t)),
    index('site_cash_entries_project_idx').on(t.projectId, t.date),
  ],
);

/**
 * Pass 10, 3.5 (0107): a count of the cash at a site. The book figure (1160 for the site) is read
 * by the server when the count is saved; the difference is counted less book. It never posts.
 */
export const siteCashCounts = pgTable(
  'site_cash_counts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    countedOn: date('counted_on').notNull(),
    bookPaise: bigint('book_paise', { mode: 'number' }).notNull(),
    countedPaise: bigint('counted_paise', { mode: 'number' }).notNull(),
    differencePaise: bigint('difference_paise', { mode: 'number' }).notNull(),
    reason: text('reason'),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    countedBy: uuid('counted_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('site_cash_counts_counted_check', sql`${t.countedPaise} >= 0`),
    check('site_cash_counts_difference_check', sql`${t.differencePaise} = ${t.countedPaise} - ${t.bookPaise}`),
    check('site_cash_counts_reason_check', sql`${t.differencePaise} = 0 or length(btrim(coalesce(${t.reason}, ''))) >= 5`),
    check('site_cash_counts_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
    uniqueIndex('site_cash_counts_request_unique').on(t.countedBy, t.requestId).where(sql`${t.requestId} is not null`),
    index('site_cash_counts_project_idx').on(t.projectId, t.countedOn),
  ],
);

/**
 * Pass 11, 3.7 (research R4, U11): a site float drafted under a request id (a contra voucher, Dr Site
 * Imprest 1160 for the site, Cr cash or bank). A retry returns the first voucher.
 */
export const siteFloatRequests = pgTable(
  'site_float_requests',
  {
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    requestId: uuid('request_id').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    voucherId: uuid('voucher_id')
      .notNull()
      .unique()
      .references(() => vouchers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'site_float_requests_pkey', columns: [t.createdBy, t.requestId] }),
    check('site_float_requests_fingerprint_check', sql`${t.requestFingerprint} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * Pass 13, 1.2 (0161): the office's repayment of one person's own-UPI spends: one payment voucher
 * (Dr 2175, Cr cash or bank), made once per request id.
 */
export const ownSpendRepayments = pgTable(
  'own_spend_repayments',
  {
    voucherId: uuid('voucher_id')
      .primaryKey()
      .references(() => vouchers.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    requestId: uuid('request_id').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('own_spend_repayments_fingerprint_check', sql`${t.requestFingerprint} ~ '^[0-9a-f]{64}$'`),
    uniqueIndex('own_spend_repayments_request_unique').on(t.createdBy, t.requestId),
  ],
);
