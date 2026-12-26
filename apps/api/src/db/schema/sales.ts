import { BILLING_MODES, JOB_LINE_SOURCES, QUOTATION_KINDS, TRADES, TRADE_UNITS, WORKS_STAGE_TRIGGERS, type AgreementDraft } from '@aghora/shared';
import { sql } from 'drizzle-orm';
import { type AnyPgColumn, bigint, boolean, check, customType, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { journalEntries, openingBalanceRows } from './accounting.js';
import { salesCreditNotes, salesInvoices } from './bills.js';
import { users } from './identity.js';
import { parties, projects } from './masters.js';
import { DOC_STATUSES, vouchers } from './vouchers.js';
import { dmsDocuments } from './dms.js';
import { materialNorms } from './contracts.js';

const money = (name: string) => bigint(name, { mode: 'number' }).notNull();
const area = (name: string) => numeric(name, { precision: 14, scale: 3 });
const created = () => ({
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
const statusCheck = (name: string, col: unknown) => check(name, sql`${col} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`);

export const QUOTE_TIERS = ['essential', 'smart', 'premium'] as const;
export const LEAD_STAGES = ['new', 'contacted', 'site_visit', 'quoted', 'negotiation', 'won', 'lost'] as const;
export const LEAD_SOURCES = ['walk_in', 'referral', 'website', 'social', 'channel_partner', 'hoarding', 'phone', 'other'] as const;
export const SALE_PATHS = ['turnkey', 'unit'] as const;
export const UNIT_STATUSES = ['available', 'held', 'booked', 'sold'] as const;
export const UNIT_SHARES = ['sale', 'landowner'] as const;
export const UNIT_KINDS = ['flat', 'house', 'plot', 'shop'] as const;
export const BOOKING_STAGES = ['pre_booking', 'booked', 'cancelled'] as const;
export const COMMISSION_STATUSES = ['accrued', 'eligible', 'approved', 'paid', 'cancelled'] as const;
export const LOST_REASONS = ['price', 'other_builder', 'budget', 'postponed', 'plot', 'no_response', 'other'] as const;
export const EXTRA_STATUSES = ['proposed', 'agreed', 'withdrawn'] as const;

/** One spec row of a tier's sheet: what is shown and printed. */
export type SpecRow = { label: string; value: string };

/** The rate card: list rate per sq ft and the specification sheet of each tier (seeded; owner edits). */
export const quoteTiers = pgTable(
  'quote_tiers',
  {
    tier: text('tier', { enum: QUOTE_TIERS }).primaryKey(),
    label: text('label').notNull(),
    tagline: text('tagline'),
    ratePaise: money('rate_paise'),
    /** Our cost per sq ft (Pass 7, 2.2): owner-entered, never printed. Null: not known. */
    costRatePaise: bigint('cost_rate_paise', { mode: 'number' }),
    specs: jsonb('specs').$type<SpecRow[]>().notNull(),
    updatedBy: uuid('updated_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    /** Pass 11, 2.2: the owner checked this tier's rates and wording (0119). */
    checkedBy: uuid('checked_by').references(() => users.id),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
  },
  (t) => [
    check('quote_tiers_tier_check', sql`${t.tier} in ('essential', 'smart', 'premium')`),
    check('quote_tiers_checked_check', sql`(${t.checkedBy} is null) = (${t.checkedAt} is null)`),
    check('quote_tiers_rate_check', sql`${t.ratePaise} > 0`),
    check('quote_tiers_cost_rate_check', sql`${t.costRatePaise} is null or ${t.costRatePaise} >= 0`),
  ],
);

/**
 * Pass 11, 2b.1 (0121): the trade rate list. Our cost and our selling rate per trade, description
 * and unit, entered by the owner or the accountant. A quotation copies the selling rate onto its
 * line, where it may be edited; nothing a quotation does writes this table.
 */
export const tradeRates = pgTable(
  'trade_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    trade: text('trade', { enum: TRADES }).notNull(),
    description: text('description').notNull(),
    unit: text('unit', { enum: TRADE_UNITS }).notNull(),
    costRatePaise: bigint('cost_rate_paise', { mode: 'number' }),
    sellRatePaise: bigint('sell_rate_paise', { mode: 'number' }),
    sac: text('sac'),
    gstBps: integer('gst_bps'),
    active: boolean('active').notNull().default(true),
    /** Pass 13, 2.2 (0169): the owner's labour per unit and sundries for the rate analysis, and when its worked cost was taken as our cost. */
    labourPerUnitPaise: bigint('labour_per_unit_paise', { mode: 'number' }),
    sundriesBps: integer('sundries_bps'),
    costWorkedAt: timestamp('cost_worked_at', { withTimezone: true }),
    /** Null for a line of the starter list. */
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('trade_rates_trade_check', sql.raw(`"trade" in (${TRADES.map((x) => `'${x}'`).join(', ')})`)),
    check('trade_rates_unit_check', sql.raw(`"unit" in (${TRADE_UNITS.map((x) => `'${x}'`).join(', ')})`)),
    check('trade_rates_description_check', sql`length(btrim(${t.description})) between 2 and 200`),
    check('trade_rates_rates_check', sql`(${t.costRatePaise} is null or ${t.costRatePaise} >= 0) and (${t.sellRatePaise} is null or ${t.sellRatePaise} > 0)`),
    check('trade_rates_sac_check', sql`${t.sac} is null or ${t.sac} ~ '^[0-9]{4,8}$'`),
    check('trade_rates_gst_check', sql`${t.gstBps} is null or ${t.gstBps} between 0 and 2800`),
    check('trade_rates_analysis_check', sql`(${t.labourPerUnitPaise} is null or ${t.labourPerUnitPaise} >= 0) and (${t.sundriesBps} is null or ${t.sundriesBps} between 0 and 10000)`),
    uniqueIndex('trade_rates_line_unique').using('btree', t.trade, sql`lower(btrim(${t.description}))`, t.unit),
  ],
);

/**
 * Channel partners (brokers). Workflow status: draft while KYC papers are collected, posted
 * once KYC is verified (by an owner or manager through its own route).
 */
export const channelPartners = pgTable(
  'channel_partners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    firmName: text('firm_name'),
    phone: text('phone').notNull(),
    email: text('email'),
    pan: text('pan'),
    gstin: text('gstin'),
    reraNo: text('rera_no'),
    address: text('address'),
    bank: jsonb('bank'),
    commissionBps: integer('commission_bps'),
    /**
     * The partner as a party (a vendor of brokerage services), made when the first commission is
     * approved: the deductee on the 194H TDS line and the payee on 2400.
     */
    partyId: uuid('party_id').references(() => parties.id),
    active: boolean('active').notNull().default(true),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    /** Unused (workflow tables carry one); partners are not numbered. */
    docNo: text('doc_no'),
    kycVerifiedAt: timestamp('kyc_verified_at', { withTimezone: true }),
    kycVerifiedBy: uuid('kyc_verified_by').references(() => users.id),
    ...created(),
  },
  (t) => [
    statusCheck('channel_partners_status_check', t.status),
    check('channel_partners_commission_check', sql`${t.commissionBps} is null or (${t.commissionBps} >= 0 and ${t.commissionBps} <= 10000)`),
    check('channel_partners_kyc_check', sql`(${t.status} = 'posted') = (${t.kycVerifiedAt} is not null)`),
  ],
);

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leadNo: text('lead_no').notNull().unique(),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    email: text('email'),
    location: text('location'),
    source: text('source', { enum: LEAD_SOURCES }).notNull(),
    channelPartnerId: uuid('channel_partner_id').references(() => channelPartners.id),
    /** Pass 13, 2.6 (0172): the client who sent a referral lead. */
    referredByPartyId: uuid('referred_by_party_id').references(() => parties.id),
    path: text('path', { enum: SALE_PATHS }).notNull().default('turnkey'),
    plotAreaSqft: area('plot_area_sqft'),
    plotDimensions: text('plot_dimensions'),
    budgetPaise: bigint('budget_paise', { mode: 'number' }),
    tierInterest: text('tier_interest', { enum: QUOTE_TIERS }),
    projectId: uuid('project_id').references(() => projects.id),
    assignedTo: uuid('assigned_to').references(() => users.id),
    stage: text('stage', { enum: LEAD_STAGES }).notNull().default('new'),
    stageChangedAt: timestamp('stage_changed_at', { withTimezone: true }).notNull().defaultNow(),
    lostReason: text('lost_reason'),
    /** Pass 8, 2.2: the reason from the short list; null on older rows ("Not given"). */
    lostReasonCode: text('lost_reason_code', { enum: LOST_REASONS }),
    notes: text('notes'),
    ...created(),
  },
  (t) => [
    check('leads_stage_check', sql`${t.stage} in ('new', 'contacted', 'site_visit', 'quoted', 'negotiation', 'won', 'lost')`),
    check('leads_source_check', sql`${t.source} in ('walk_in', 'referral', 'website', 'social', 'channel_partner', 'hoarding', 'phone', 'other')`),
    check('leads_path_check', sql`${t.path} in ('turnkey', 'unit')`),
    check('leads_lost_reason_check', sql`${t.stage} <> 'lost' or ${t.lostReason} is not null`),
    check('leads_partner_check', sql`${t.source} <> 'channel_partner' or ${t.channelPartnerId} is not null`),
    check('leads_referrer_check', sql`${t.referredByPartyId} is null or ${t.source} = 'referral'`),
    index('leads_stage_idx').on(t.stage),
    index('leads_phone_idx').on(t.phone),
    index('leads_referred_by_idx').on(t.referredByPartyId).where(sql`${t.referredByPartyId} is not null`),
  ],
);

/** Append-only log of what happened with a lead (calls, visits, stage moves, quotes, bookings). */
export const leadActivities = pgTable(
  'lead_activities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id),
    kind: text('kind').notNull(),
    body: text('body').notNull(),
    /** A linked record (quotation, booking, follow-up). */
    refType: text('ref_type'),
    refId: uuid('ref_id'),
    by: uuid('by')
      .notNull()
      .references(() => users.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('lead_activities_lead_idx').on(t.leadId, t.at)],
);

export const leadFollowUps = pgTable(
  'lead_follow_ups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id),
    dueDate: date('due_date').notNull(),
    purpose: text('purpose').notNull(),
    assignedTo: uuid('assigned_to').references(() => users.id),
    status: text('status', { enum: ['open', 'done', 'cancelled'] }).notNull().default('open'),
    outcome: text('outcome'),
    doneAt: timestamp('done_at', { withTimezone: true }),
    doneBy: uuid('done_by').references(() => users.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('lead_follow_ups_status_check', sql`${t.status} in ('open', 'done', 'cancelled')`),
    check('lead_follow_ups_done_check', sql`(${t.status} = 'open') = (${t.doneAt} is null)`),
    index('lead_follow_ups_due_idx').on(t.status, t.dueDate),
    index('lead_follow_ups_lead_idx').on(t.leadId),
  ],
);

/** Identity printed on this approved quotation version, independent of later contact edits. */
export interface QuotationDocumentContacts {
  client: { name: string; phone: string; email: string | null; location: string | null };
  company: { companyName: string; companyAddress: string; companyGstin: string | null };
}

/**
 * A three-tier quotation for a lead. Approval (status posted) clears it to send and gives it
 * its QT number; a revision is a new row (version + 1) with the same number, and approving it
 * supersedes the one before.
 */
export const quotations = pgTable(
  'quotations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no'),
    version: integer('version').notNull().default(1),
    parentId: uuid('parent_id'),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id),
    quoteDate: date('quote_date').notNull(),
    validUntil: date('valid_until').notNull(),
    plotAreaSqft: area('plot_area_sqft'),
    plotDimensions: text('plot_dimensions'),
    facing: text('facing'),
    siteLocation: text('site_location'),
    builtUpSqft: area('built_up_sqft').notNull(),
    gstBps: integer('gst_bps').notNull(),
    /** Deepest discount of a quoted rate off the rate card (bps), for the approval rule. */
    discountBps: integer('discount_bps').notNull().default(0),
    terms: text('terms'),
    notes: text('notes'),
    documentContacts: jsonb('document_contacts').$type<QuotationDocumentContacts>(),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: uuid('sent_by').references(() => users.id),
    outcome: text('outcome', { enum: ['accepted', 'declined', 'superseded'] }),
    acceptedTier: text('accepted_tier', { enum: QUOTE_TIERS }),
    outcomeAt: timestamp('outcome_at', { withTimezone: true }),
    outcomeBy: uuid('outcome_by').references(() => users.id),
    outcomeNote: text('outcome_note'),
    /** Pass 8, 2.2: why the client declined, from the short list. */
    declineReasonCode: text('decline_reason_code', { enum: LOST_REASONS }),
    /** Pass 11, 2.1: the approver confirmed sending GST while the firm has no GSTIN (0118). */
    gstinMissingOkBy: uuid('gstin_missing_ok_by').references(() => users.id),
    gstinMissingOkAt: timestamp('gstin_missing_ok_at', { withTimezone: true }),
    /** Pass 11, 2b.3 (0122): turnkey (three tiers, as before) or works (priced lines). */
    kind: text('kind', { enum: QUOTATION_KINDS }).notNull().default('turnkey'),
    /** A works quotation's totals (null on a turnkey quotation, whose totals are per tier). */
    worksTaxablePaise: bigint('works_taxable_paise', { mode: 'number' }),
    worksCgstPaise: bigint('works_cgst_paise', { mode: 'number' }),
    worksSgstPaise: bigint('works_sgst_paise', { mode: 'number' }),
    worksRoundOffPaise: bigint('works_round_off_paise', { mode: 'number' }),
    worksTotalPaise: bigint('works_total_paise', { mode: 'number' }),
    /** Pass 12, 3.3 (0145): a works quotation for a land owner's own unit (share 'landowner'). */
    forUnitId: uuid('for_unit_id').references((): AnyPgColumn => units.id),
    /** Pass 12, 3.11 (0151): a works quotation's defect repair months; null on turnkey and on works quotations made before. */
    defectMonths: integer('defect_months'),
    ...created(),
  },
  (t) => [
    statusCheck('quotations_status_check', t.status),
    check('quotations_for_unit_check', sql`${t.forUnitId} is null or ${t.kind} = 'works'`),
    check('quotations_defect_months_check', sql`${t.defectMonths} is null or (${t.kind} = 'works' and ${t.defectMonths} between 0 and 120)`),
    check('quotations_kind_check', sql`${t.kind} in ('turnkey','works')`),
    check('quotations_works_total_check', sql`(${t.kind} = 'works') = (${t.worksTotalPaise} is not null) and (${t.worksTotalPaise} is null) = (${t.worksTaxablePaise} is null)`),
    check('quotations_gstin_missing_ok_check', sql`(${t.gstinMissingOkBy} is null) = (${t.gstinMissingOkAt} is null)`),
    unique('quotations_doc_version_unique').on(t.docNo, t.version),
    check('quotations_posted_numbered_check', sql`${t.status} <> 'posted' or ${t.docNo} is not null`),
    // Pass 11, 2b.3: an accepted works quotation has no tier (0122 widened this check).
    check('quotations_accepted_check', sql`CASE WHEN ${t.kind} = 'works' THEN ${t.acceptedTier} IS NULL ELSE (${t.outcome} = 'accepted') = (${t.acceptedTier} IS NOT NULL) END`),
    check('quotations_outcome_check', sql`${t.outcome} is null or ${t.status} in ('posted', 'cancelled')`),
    index('quotations_lead_idx').on(t.leadId),
    index('quotations_status_idx').on(t.status),
  ],
);

export const quotationFloors = pgTable(
  'quotation_floors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => quotations.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    areaSqft: area('area_sqft').notNull(),
  },
  (t) => [unique('quotation_floors_line_unique').on(t.quotationId, t.lineNo)],
);

/** Each tier's price on the quotation, with the rate card's spec sheet as it stood (a snapshot). */
export const quotationTiers = pgTable(
  'quotation_tiers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => quotations.id),
    tier: text('tier', { enum: QUOTE_TIERS }).notNull(),
    label: text('label').notNull(),
    tagline: text('tagline'),
    listRatePaise: money('list_rate_paise'),
    ratePaise: money('rate_paise'),
    /** The rate card's cost when this quotation was made (Pass 7, 2.2). Never printed. */
    costRatePaise: bigint('cost_rate_paise', { mode: 'number' }),
    specs: jsonb('specs').$type<SpecRow[]>().notNull(),
    constructionPaise: money('construction_paise'),
    extrasPaise: money('extras_paise'),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    roundOffPaise: bigint('round_off_paise', { mode: 'number' }).notNull(),
    totalPaise: money('total_paise'),
  },
  (t) => [
    unique('quotation_tiers_tier_unique').on(t.quotationId, t.tier),
    check('quotation_tiers_rate_check', sql`${t.ratePaise} > 0`),
    check('quotation_tiers_cost_rate_check', sql`${t.costRatePaise} is null or ${t.costRatePaise} >= 0`),
  ],
);

export const quotationExtras = pgTable(
  'quotation_extras',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => quotations.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    qty: area('qty').notNull(),
    unit: text('unit').notNull(),
    ratePaise: money('rate_paise'),
    amountPaise: money('amount_paise'),
    /** Pass 11, 2b.5 (0122): the trade rate line it came from, and our cost then (never printed). */
    tradeRateId: uuid('trade_rate_id').references(() => tradeRates.id),
    costRatePaise: bigint('cost_rate_paise', { mode: 'number' }),
  },
  (t) => [
    unique('quotation_extras_line_unique').on(t.quotationId, t.lineNo),
    check('quotation_extras_cost_rate_check', sql`${t.costRatePaise} is null or ${t.costRatePaise} >= 0`),
  ],
);

/**
 * Pass 11, 2b.3 (0122): a works quotation's priced lines. The rate is the quotation's (it may
 * differ from the list); the list's selling rate and our cost at the time are kept beside it.
 */
export const quotationLines = pgTable(
  'quotation_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => quotations.id),
    lineNo: integer('line_no').notNull(),
    tradeRateId: uuid('trade_rate_id').references(() => tradeRates.id),
    trade: text('trade', { enum: TRADES }).notNull(),
    description: text('description').notNull(),
    unit: text('unit', { enum: TRADE_UNITS }).notNull(),
    qty: area('qty').notNull(),
    ratePaise: money('rate_paise'),
    listRatePaise: bigint('list_rate_paise', { mode: 'number' }),
    /** Never printed; shown to the owner and the manager. */
    costRatePaise: bigint('cost_rate_paise', { mode: 'number' }),
    sac: text('sac'),
    gstBps: integer('gst_bps'),
    amountPaise: money('amount_paise'),
    /** Pass 13, 2.1 (0168): an optional line, left out of the totals; it becomes a job line only when chosen at booking. */
    optional: boolean('optional').notNull().default(false),
  },
  (t) => [
    unique('quotation_lines_line_unique').on(t.quotationId, t.lineNo),
    check('quotation_lines_trade_check', sql.raw(`"trade" in (${TRADES.map((x) => `'${x}'`).join(', ')})`)),
    check('quotation_lines_unit_check', sql.raw(`"unit" in (${TRADE_UNITS.map((x) => `'${x}'`).join(', ')})`)),
    check(
      'quotation_lines_values_check',
      sql`${t.qty} > 0 and ${t.ratePaise} > 0 and ${t.amountPaise} >= 0 and (${t.listRatePaise} is null or ${t.listRatePaise} > 0) and (${t.costRatePaise} is null or ${t.costRatePaise} >= 0)`,
    ),
    index('quotation_lines_trade_rate_idx').on(t.tradeRateId),
  ],
);

/** Pass 12, 1.2 (0135): the rows behind a works line's quantity. Kept in the app, never printed. */
export const quotationLineMeasures = pgTable(
  'quotation_line_measures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quotationLineId: uuid('quotation_line_id').notNull().references(() => quotationLines.id),
    rowNo: integer('row_no').notNull(),
    /** "Hall, north wall". */
    place: text('place'),
    nos: numeric('nos', { precision: 12, scale: 3 }).notNull().default('1'),
    length: numeric('length', { precision: 12, scale: 3 }),
    breadth: numeric('breadth', { precision: 12, scale: 3 }),
    height: numeric('height', { precision: 12, scale: 3 }),
    /** Signed: a deduction is negative. Computed by the API. */
    qty: area('qty').notNull(),
    deduction: boolean('deduction').notNull().default(false),
  },
  (t) => [
    unique('quotation_line_measures_row_unique').on(t.quotationLineId, t.rowNo),
    check('quotation_line_measures_sign_check', sql`(${t.deduction} and ${t.qty} < 0) or (not ${t.deduction} and ${t.qty} > 0)`),
  ],
);

export const quotationStages = pgTable(
  'quotation_stages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => quotations.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    bps: integer('bps').notNull(),
  },
  (t) => [unique('quotation_stages_line_unique').on(t.quotationId, t.lineNo), check('quotation_stages_bps_check', sql`${t.bps} > 0 and ${t.bps} <= 10000`)],
);

/** Saleable units of a development project. */
export const units = pgTable(
  'units',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    unitNo: text('unit_no').notNull(),
    unitType: text('unit_type').notNull(),
    block: text('block'),
    floor: text('floor'),
    areaSqft: area('area_sqft').notNull(),
    carpetAreaSqft: area('carpet_area_sqft'),
    ratePaise: money('rate_paise'),
    otherChargesPaise: money('other_charges_paise').default(0),
    facing: text('facing'),
    notes: text('notes'),
    status: text('status', { enum: UNIT_STATUSES }).notNull().default('available'),
    /** 'landowner': kept for the landowners under an area-share JV; never sold. */
    share: text('share', { enum: UNIT_SHARES }).notNull().default('sale'),
    landownerNote: text('landowner_note'),
    /** The live booking (pre-booking or booked) holding the unit. */
    bookingId: uuid('booking_id'),
    /** Pass 13, 2.7: flat, house, plot or shop; the plot fields are for a plot only. */
    kind: text('kind', { enum: UNIT_KINDS }).notNull().default('flat'),
    plotLengthFt: numeric('plot_length_ft', { precision: 12, scale: 3 }),
    plotBreadthFt: numeric('plot_breadth_ft', { precision: 12, scale: 3 }),
    roadWidthFt: numeric('road_width_ft', { precision: 8, scale: 2 }),
    corner: boolean('corner').notNull().default(false),
    khasraNo: text('khasra_no'),
    ...created(),
  },
  (t) => [
    check('units_kind_check', sql`${t.kind} in ('flat', 'house', 'plot', 'shop')`),
    check(
      'units_plot_check',
      sql`(${t.plotLengthFt} is null or ${t.plotLengthFt} > 0) and (${t.plotBreadthFt} is null or ${t.plotBreadthFt} > 0) and (${t.roadWidthFt} is null or ${t.roadWidthFt} > 0) and (${t.kind} = 'plot' or (${t.plotLengthFt} is null and ${t.plotBreadthFt} is null and ${t.roadWidthFt} is null and ${t.khasraNo} is null and not ${t.corner}))`,
    ),
    unique('units_project_no_unique').on(t.projectId, t.unitNo),
    check('units_status_check', sql`${t.status} in ('available', 'held', 'booked', 'sold')`),
    check('units_booking_check', sql`(${t.status} = 'available') = (${t.bookingId} is null)`),
    check('units_share_check', sql`${t.share} in ('sale', 'landowner')`),
    check('units_rate_check', sql`${t.ratePaise} > 0 and ${t.otherChargesPaise} >= 0`),
    index('units_project_idx').on(t.projectId),
  ],
);

/**
 * A sale: a turnkey construction contract (kind turnkey, from a won lead and its accepted quote)
 * or a unit in a development (kind unit). pre_booking: token / EOI, scope or unit held until
 * hold_until; booked: agreement executed. Money moves only through vouchers and sales invoices.
 */
export const bookings = pgTable(
  'bookings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingNo: text('booking_no').notNull().unique(),
    kind: text('kind', { enum: SALE_PATHS }).notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    unitId: uuid('unit_id').references(() => units.id),
    clientPartyId: uuid('client_party_id')
      .notNull()
      .references(() => parties.id),
    leadId: uuid('lead_id').references(() => leads.id),
    quotationId: uuid('quotation_id').references(() => quotations.id),
    tier: text('tier', { enum: QUOTE_TIERS }),
    channelPartnerId: uuid('channel_partner_id').references(() => channelPartners.id),
    stage: text('stage', { enum: BOOKING_STAGES }).notNull().default('pre_booking'),
    bookingDate: date('booking_date').notNull(),
    holdUntil: date('hold_until'),
    agreementDate: date('agreement_date'),
    agreementValuePaise: money('agreement_value_paise'),
    gstBps: integer('gst_bps').notNull(),
    tokenAmountPaise: bigint('token_amount_paise', { mode: 'number' }),
    /** Unit sales: the sale deed registration. */
    registeredOn: date('registered_on'),
    notes: text('notes'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    /** Pass 10, 2.1 (0100): a revised completion date with its note, and the actual dates as recorded. */
    revisedCompletionOn: date('revised_completion_on'),
    revisedCompletionNote: text('revised_completion_note'),
    actualStartOn: date('actual_start_on'),
    actualCompletionOn: date('actual_completion_on'),
    /** Pass 12, 2.1 (0139): how a works booking is billed; null: by stages, as before. */
    billingMode: text('billing_mode', { enum: BILLING_MODES }),
    /** Pass 12, 3.3 (0145): a land owner's works job, booked in the unit's project; the unit is not sold. */
    forUnitId: uuid('for_unit_id').references((): AnyPgColumn => units.id),
    ...created(),
  },
  (t) => [
    check('bookings_kind_check', sql`${t.kind} in ('turnkey', 'unit')`),
    check('bookings_for_unit_check', sql`${t.forUnitId} is null or ${t.kind} = 'turnkey'`),
    check('bookings_stage_check', sql`${t.stage} in ('pre_booking', 'booked', 'cancelled')`),
    check('bookings_unit_check', sql`(${t.kind} = 'unit') = (${t.unitId} is not null)`),
    check('bookings_agreement_check', sql`${t.stage} <> 'booked' or ${t.agreementDate} is not null`),
    check('bookings_cancel_check', sql`(${t.stage} = 'cancelled') = (${t.cancelledAt} is not null)`),
    check('bookings_value_check', sql`${t.agreementValuePaise} > 0`),
    check('bookings_revised_note_check', sql`(${t.revisedCompletionOn} is null) = (${t.revisedCompletionNote} is null)`),
    check('bookings_actual_dates_check', sql`${t.actualCompletionOn} is null or ${t.actualStartOn} is null or ${t.actualCompletionOn} >= ${t.actualStartOn}`),
    check('bookings_billing_mode_check', sql`${t.billingMode} is null or ${t.billingMode} in ('stages','measurement')`),
    index('bookings_project_idx').on(t.projectId),
    index('bookings_client_idx').on(t.clientPartyId),
  ],
);

/** The booking's payment schedule; a demand raises a sales invoice for the stage. */
export const bookingStages = pgTable(
  'booking_stages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    bps: integer('bps').notNull(),
    /** This stage's part of the agreement value, before GST. */
    amountPaise: money('amount_paise'),
    salesInvoiceId: uuid('sales_invoice_id').references(() => salesInvoices.id),
    demandedAt: timestamp('demanded_at', { withTimezone: true }),
    dueDate: date('due_date'),
    /** Pass 9, 2.3: the site milestones that finish this stage (all of them); null: matched by name. */
    siteMilestones: text('site_milestones').array(),
    /** Pass 12, 2.1 (0139): the site record that finishes a works stage; null: matched by name. */
    worksTrigger: text('works_trigger', { enum: WORKS_STAGE_TRIGGERS }),
  },
  (t) => [
    unique('booking_stages_line_unique').on(t.bookingId, t.lineNo),
    check('booking_stages_bps_check', sql`${t.bps} > 0 and ${t.bps} <= 10000`),
    check('booking_stages_demand_check', sql`(${t.salesInvoiceId} is null) = (${t.demandedAt} is null)`),
    check('booking_stages_works_trigger_check', sql`${t.worksTrigger} is null or ${t.worksTrigger} in ('on_booking','start_of_work','all_measured')`),
  ],
);

/** Vouchers raised from a booking: token and stage receipts, and advance adjustments. */
export const bookingReceipts = pgTable(
  'booking_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id),
    voucherId: uuid('voucher_id')
      .notNull()
      .unique()
      .references(() => vouchers.id),
    kind: text('kind', { enum: ['token', 'payment', 'advance_adjustment', 'pass_through'] }).notNull(),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    /** The gross credited to the client. */
    amountPaise: money('amount_paise'),
    /** TDS the client deducted (Pass 7, 2.6): bank gets amount − tds, 1180 gets tds. */
    tdsPaise: money('tds_paise').default(0),
    tdsSection: text('tds_section', { enum: ['194-IA', '194C'] }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('booking_receipts_tds_check', sql`${t.tdsPaise} >= 0 and ${t.tdsPaise} < ${t.amountPaise}`),
    check('booking_receipts_tds_section_check', sql`${t.tdsSection} in ('194-IA', '194C')`),
    check('booking_receipts_tds_pair_check', sql`(${t.tdsPaise} = 0) = (${t.tdsSection} is null)`),
    check('booking_receipts_kind_check', sql`${t.kind} in ('token', 'payment', 'advance_adjustment', 'pass_through')`),
    index('booking_receipts_booking_idx').on(t.bookingId),
    check('booking_receipts_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
    uniqueIndex('booking_receipts_request_unique').on(t.bookingId, t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
  ],
);

/** Channel partner commission on one booking (one row per booking). */
export const commissions = pgTable(
  'commissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id),
    channelPartnerId: uuid('channel_partner_id')
      .notNull()
      .references(() => channelPartners.id),
    basePaise: money('base_paise'),
    bps: integer('bps').notNull(),
    amountPaise: money('amount_paise'),
    tdsBps: integer('tds_bps').notNull().default(0),
    tdsPaise: money('tds_paise').default(0),
    netPaise: money('net_paise'),
    status: text('status', { enum: COMMISSION_STATUSES }).notNull().default('accrued'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    entryNo: text('entry_no'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedBy: uuid('approved_by').references(() => users.id),
    voucherId: uuid('voucher_id').references(() => vouchers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('commissions_status_check', sql`${t.status} in ('accrued', 'eligible', 'approved', 'paid', 'cancelled')`),
    check('commissions_net_check', sql`${t.netPaise} = ${t.amountPaise} - ${t.tdsPaise} and ${t.tdsPaise} >= 0`),
    check('commissions_posted_check', sql`(${t.status} in ('approved', 'paid')) = (${t.journalEntryId} is not null) or ${t.status} = 'cancelled'`),
    index('commissions_partner_idx').on(t.channelPartnerId),
  ],
);

/** Negotiations are preserved as immutable revisions, independently of the quoted package. */
export const constructionAgreements = pgTable(
  'construction_agreements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quotationId: uuid('quotation_id').notNull().references(() => quotations.id),
    revision: integer('revision').notNull(),
    basis: text('basis').notNull(),
    draft: jsonb('draft').$type<AgreementDraft>().notNull(),
    quoteSnapshot: jsonb('quote_snapshot').$type<Record<string, unknown>>().notNull(),
    taxablePaise: money('taxable_paise'),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('construction_agreements_quote_revision_unique').on(t.quotationId, t.revision),
    check('construction_agreements_revision_check', sql`${t.revision} > 0`),
    check('construction_agreements_taxable_check', sql`${t.taxablePaise} > 0 and ${t.taxablePaise} <= 10000000000000`),
  ],
);

const fileBytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/**
 * Scanned contract. Immutable, including after a booking cancellation. A wrong upload is
 * withdrawn by an owner (signedAgreementWithdrawals), never changed; a booking's signed copy
 * is its one copy without a withdrawal.
 */
export const signedConstructionAgreements = pgTable('signed_construction_agreements', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookingId: uuid('booking_id').notNull().references(() => bookings.id),
  quotationId: uuid('quotation_id').notNull().references(() => quotations.id),
  quotationVersion: integer('quotation_version').notNull(),
  agreementRevision: integer('agreement_revision').notNull(),
  /** Pass 11, 2b.6 (0122): null for a works booking, which has no tier. */
  tier: text('tier', { enum: QUOTE_TIERS }),
  taxablePaise: money('taxable_paise'),
  clientSigner: text('client_signer').notNull(),
  aghoraSigner: text('aghora_signer').notNull(),
  clientSignedOn: date('client_signed_on').notNull(),
  aghoraSignedOn: date('aghora_signed_on').notNull(),
  recordedBy: uuid('recorded_by').notNull().references(() => users.id),
  recorderName: text('recorder_name').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  pdf: fileBytes('pdf').notNull(),
  bytes: integer('bytes').notNull(),
  sha256: text('sha256').notNull().unique('signed_construction_agreements_digest_unique'),
}, t => [
  check('signed_construction_agreements_digest_check', sql`${t.sha256} = encode(sha256(${t.pdf}), 'hex')`),
  index('signed_construction_agreements_booking_idx').on(t.bookingId, t.recordedAt),
]);

/** An owner's withdrawal of a wrongly uploaded signed copy, with the reason. Append-only. */
export const signedAgreementWithdrawals = pgTable('signed_agreement_withdrawals', {
  signedAgreementId: uuid('signed_agreement_id').primaryKey().references(() => signedConstructionAgreements.id),
  bookingId: uuid('booking_id').notNull().references(() => bookings.id),
  reason: text('reason').notNull(),
  withdrawnBy: uuid('withdrawn_by').notNull().references(() => users.id),
  withdrawnByName: text('withdrawn_by_name').notNull(),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index('signed_agreement_withdrawals_booking_idx').on(t.bookingId),
  check('signed_agreement_withdrawals_reason_check', sql`length(btrim(${t.reason})) between 5 and 500`),
]);

/** Pass 8, 2.1: priced extra work after the agreement; demanded only once the client agreed. */
export const bookingExtras = pgTable(
  'booking_extras',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    extraNo: integer('extra_no').notNull(),
    description: text('description').notNull(),
    /** Before GST. */
    amountPaise: money('amount_paise'),
    status: text('status', { enum: EXTRA_STATUSES }).notNull().default('proposed'),
    agreedNote: text('agreed_note'),
    agreedBy: uuid('agreed_by').references(() => users.id),
    agreedAt: timestamp('agreed_at', { withTimezone: true }),
    /** The client's WhatsApp reply, filed in Documents (dms_documents). */
    agreedDocumentId: uuid('agreed_document_id'),
    salesInvoiceId: uuid('sales_invoice_id').references(() => salesInvoices.id),
    demandedAt: timestamp('demanded_at', { withTimezone: true }),
    /** When the client is to pay the extra's demand (as for a stage). */
    dueDate: date('due_date'),
    withdrawnReason: text('withdrawn_reason'),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    /** Pass 12, 3.2 (0144): on a RERA project, whether the extra changes the sanctioned plan, and its two papers. */
    planChange: boolean('plan_change'),
    consentDocumentId: uuid('consent_document_id').references(() => dmsDocuments.id),
    architectNoteDocumentId: uuid('architect_note_document_id').references(() => dmsDocuments.id),
  },
  (t) => [
    unique('booking_extras_no_unique').on(t.bookingId, t.extraNo),
    check('booking_extras_plan_change_check', sql`${t.planChange} is not true or (${t.consentDocumentId} is not null and ${t.architectNoteDocumentId} is not null)`),
    check('booking_extras_status_check', sql`${t.status} in ('proposed', 'agreed', 'withdrawn')`),
    check('booking_extras_agreed_check', sql`(${t.status} = 'agreed') = (${t.agreedAt} is not null)`),
    check('booking_extras_invoice_check', sql`${t.salesInvoiceId} is null or ${t.status} = 'agreed'`),
    index('booking_extras_booking_idx').on(t.bookingId),
  ],
);

/**
 * Pass 12, 3.1 (0144): an extra by quantity. A line from the trade rate list starts at the list's
 * selling rate (editable here; the list is never written) or is typed; a reduction names the job
 * line it lowers and has a negative quantity and amount.
 */
export const bookingExtraLines = pgTable(
  'booking_extra_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    extraId: uuid('extra_id').notNull().references(() => bookingExtras.id),
    lineNo: integer('line_no').notNull(),
    tradeRateId: uuid('trade_rate_id').references(() => tradeRates.id),
    reducesJobLineId: uuid('reduces_job_line_id').references(() => jobLines.id),
    trade: text('trade', { enum: TRADES }).notNull(),
    description: text('description').notNull(),
    unit: text('unit', { enum: TRADE_UNITS }).notNull(),
    /** Negative for a reduction. */
    qty: area('qty').notNull(),
    ratePaise: money('rate_paise'),
    listRatePaise: bigint('list_rate_paise', { mode: 'number' }),
    costRatePaise: bigint('cost_rate_paise', { mode: 'number' }),
    sac: text('sac'),
    gstBps: integer('gst_bps'),
    /** round(qty × rate); negative for a reduction. */
    amountPaise: money('amount_paise'),
  },
  (t) => [
    unique('booking_extra_lines_line_unique').on(t.extraId, t.lineNo),
    check('booking_extra_lines_trade_check', sql.raw(`"trade" in (${TRADES.map((x) => `'${x}'`).join(', ')})`)),
    check('booking_extra_lines_unit_check', sql.raw(`"unit" in (${TRADE_UNITS.map((x) => `'${x}'`).join(', ')})`)),
    check('booking_extra_lines_sign_check', sql`${t.qty} <> 0 and ((${t.qty} < 0) = (${t.reducesJobLineId} is not null)) and ${t.ratePaise} > 0 and (${t.costRatePaise} is null or ${t.costRatePaise} >= 0)`),
    index('booking_extra_lines_extra_idx').on(t.extraId),
  ],
);

/** Pass 12, 3.6 (0148): the material norms of a list line, for the job's material list. */
export const tradeRateNorms = pgTable(
  'trade_rate_norms',
  {
    tradeRateId: uuid('trade_rate_id')
      .notNull()
      .references(() => tradeRates.id),
    normId: uuid('norm_id')
      .notNull()
      .references(() => materialNorms.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tradeRateId, t.normId] }), index('trade_rate_norms_norm_idx').on(t.normId)],
);

/** Pass 12, 3.9 (0149): material the client supplies, by quantity only (no value, nothing posts). */
export const clientMaterialMoves = pgTable(
  'client_material_moves',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    material: text('material').notNull(),
    unit: text('unit').notNull(),
    movedOn: date('moved_on').notNull(),
    kind: text('kind', { enum: ['received', 'used', 'returned', 'broken'] }).notNull(),
    qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
    photoDocumentId: uuid('photo_document_id').references(() => dmsDocuments.id),
    note: text('note'),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('client_material_moves_kind_check', sql`${t.kind} in ('received','used','returned','broken')`),
    check('client_material_moves_qty_check', sql`${t.qty} > 0`),
    check('client_material_moves_photo_check', sql`${t.kind} not in ('received','broken') or ${t.photoDocumentId} is not null`),
    check('client_material_moves_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
    uniqueIndex('client_material_moves_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    index('client_material_moves_booking_idx').on(t.bookingId, t.movedOn),
  ],
);

/**
 * Pass 10, 2.2 (0101): a credit the client earns for omitted or downgraded work, before GST. Agreed
 * only with the client's signed change filed in Documents; applied either to the last stage's
 * demand (`stageId`) or by a sales credit note (`creditNoteId`).
 */
export const bookingCredits = pgTable(
  'booking_credits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    creditNo: integer('credit_no').notNull(),
    description: text('description').notNull(),
    amountPaise: money('amount_paise'),
    status: text('status', { enum: EXTRA_STATUSES }).notNull().default('proposed'),
    agreedDocumentId: uuid('agreed_document_id').references(() => dmsDocuments.id),
    agreedBy: uuid('agreed_by').references(() => users.id),
    agreedAt: timestamp('agreed_at', { withTimezone: true }),
    stageId: uuid('stage_id').references(() => bookingStages.id),
    creditNoteId: uuid('credit_note_id').references(() => salesCreditNotes.id),
    withdrawnReason: text('withdrawn_reason'),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('booking_credits_amount_check', sql`${t.amountPaise} > 0`),
    check('booking_credits_status_check', sql`${t.status} in ('proposed','agreed','withdrawn')`),
    check('booking_credits_agreed_check', sql`${t.status} <> 'agreed' or (${t.agreedDocumentId} is not null and ${t.agreedAt} is not null)`),
    unique('booking_credits_no_unique').on(t.bookingId, t.creditNo),
    index('booking_credits_booking_idx').on(t.bookingId),
  ],
);

/** Pass 10, 2.3 (0102): a floor as measured jointly with the client. */
export interface FinalAccountFloor {
  name: string;
  areaSqft: string;
}

/**
 * Pass 10, 2.3 (0102): the client's final account at handover. Signing freezes every figure in
 * `snapshot`; it never changes the booking value or raises a demand.
 */
export const bookingFinalAccounts = pgTable(
  'booking_final_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').notNull().unique().references(() => bookings.id),
    floors: jsonb('floors').$type<FinalAccountFloor[]>().notNull(),
    /** Per sq ft, before GST. */
    ratePaise: money('rate_paise'),
    rateNote: text('rate_note'),
    measurementDocumentId: uuid('measurement_document_id').references(() => dmsDocuments.id),
    status: text('status', { enum: ['draft', 'signed'] }).notNull().default('draft'),
    signedDocumentId: uuid('signed_document_id').references(() => dmsDocuments.id),
    signedOn: date('signed_on'),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>(),
    ...created(),
  },
  (t) => [
    check('booking_final_accounts_rate_check', sql`${t.ratePaise} > 0`),
    check('booking_final_accounts_status_check', sql`${t.status} in ('draft','signed')`),
    check('booking_final_accounts_signed_check', sql`${t.status} <> 'signed' or (${t.signedDocumentId} is not null and ${t.signedOn} is not null and ${t.snapshot} is not null)`),
  ],
);

/**
 * Pass 10, 2.4 (0103): a TDS Receivable (1180) line a client deducted, as seen in Form 168 (earlier
 * 26AS): the date, the amount seen (never more than the line) and a note. Typed, not imported.
 */
export const clientTdsChecks = pgTable(
  'client_tds_checks',
  {
    /** A journal line (append-only, so no foreign key: see 0103). */
    journalLineId: uuid('journal_line_id').primaryKey(),
    seenOn: date('seen_on').notNull(),
    seenPaise: money('seen_paise'),
    note: text('note'),
    checkedBy: uuid('checked_by').notNull().references(() => users.id),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('client_tds_checks_paise_check', sql`${t.seenPaise} > 0`)],
);

/**
 * Pass 10, 2.5 (0104): the work-in-progress worksheet of a turnkey booking for a financial year:
 * the typed cost to finish, the figures behind it, and the optional draft journal (31 March) with
 * its reversal (1 April), both or neither. One per year and booking.
 */
export const wipWorksheets = pgTable(
  'wip_worksheets',
  {
    fy: text('fy').notNull(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    toFinishPaise: money('to_finish_paise'),
    computed: jsonb('computed').$type<Record<string, unknown>>().notNull(),
    voucherId: uuid('voucher_id').unique().references(() => vouchers.id),
    reversalVoucherId: uuid('reversal_voucher_id').unique().references(() => vouchers.id),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.fy, t.bookingId] }),
    check('wip_worksheets_to_finish_check', sql`${t.toFinishPaise} >= 0`),
    check('wip_worksheets_pair_check', sql`(${t.voucherId} is null) = (${t.reversalVoucherId} is null)`),
  ],
);

export const CHOICE_STATUSES = ['open', 'chosen', 'withdrawn'] as const;

/**
 * Pass 9, 2.5: the client's choice of tiles, fittings or paint for a booking, started from the
 * tier's specification lines. A choice counts only with the client's reply filed in Documents; an
 * upgrade over the allowance becomes a client extra (`extra_id`).
 */
export const bookingChoices = pgTable(
  'booking_choices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    /** The tier's specification line, copied when the choices were started. */
    spec: text('spec'),
    neededBy: date('needed_by'),
    /** Allowance per unit, before GST. */
    allowanceRatePaise: bigint('allowance_rate_paise', { mode: 'number' }),
    allowanceUnit: text('allowance_unit'),
    qty: area('qty'),
    status: text('status', { enum: CHOICE_STATUSES }).notNull().default('open'),
    choice: text('choice'),
    chosenRatePaise: bigint('chosen_rate_paise', { mode: 'number' }),
    /** The client's WhatsApp reply, filed in Documents (dms_documents). */
    replyDocumentId: uuid('reply_document_id'),
    extraId: uuid('extra_id').references(() => bookingExtras.id),
    chosenAt: timestamp('chosen_at', { withTimezone: true }),
    chosenBy: uuid('chosen_by').references(() => users.id),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('booking_choices_status_check', sql`${t.status} in ('open','chosen','withdrawn')`),
    check('booking_choices_chosen_check', sql`${t.status} <> 'chosen' or (${t.choice} is not null and ${t.replyDocumentId} is not null)`),
    unique('booking_choices_line_unique').on(t.bookingId, t.lineNo),
    index('booking_choices_booking_idx').on(t.bookingId),
  ],
);

/**
 * Pass 12, 1.1 (0134): a works booking's own copy of the quoted lines, made when it is booked, and
 * (3.1) the lines of agreed extras. Measured, billed and costed; the quotation is never read again.
 */
export const jobLines = pgTable(
  'job_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    lineNo: integer('line_no').notNull(),
    source: text('source', { enum: JOB_LINE_SOURCES }).notNull(),
    quotationLineId: uuid('quotation_line_id').references(() => quotationLines.id),
    /** 3.1 (0144) adds its foreign key to booking_extra_lines. */
    extraLineId: uuid('extra_line_id'),
    trade: text('trade', { enum: TRADES }).notNull(),
    description: text('description').notNull(),
    unit: text('unit', { enum: TRADE_UNITS }).notNull(),
    /** The quantity agreed for this line. */
    qty: area('qty').notNull(),
    /** The quoted (or agreed) rate before GST. */
    ratePaise: money('rate_paise'),
    /** Our cost then: never printed, never to a supervisor. */
    costRatePaise: bigint('cost_rate_paise', { mode: 'number' }),
    sac: text('sac'),
    gstBps: integer('gst_bps'),
    amountPaise: money('amount_paise'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('job_lines_line_unique').on(t.bookingId, t.lineNo),
    check('job_lines_source_check', sql`${t.source} in ('quoted','extra')`),
    check('job_lines_link_check', sql`((${t.source} = 'quoted') = (${t.quotationLineId} is not null)) and ((${t.source} = 'extra') = (${t.extraLineId} is not null))`),
    check('job_lines_trade_check', sql.raw(`"trade" in (${TRADES.map((x) => `'${x}'`).join(', ')})`)),
    check('job_lines_unit_check', sql.raw(`"unit" in (${TRADE_UNITS.map((x) => `'${x}'`).join(', ')})`)),
    check('job_lines_values_check', sql`${t.qty} > 0 and ${t.ratePaise} > 0 and ${t.amountPaise} >= 0 and (${t.costRatePaise} is null or ${t.costRatePaise} >= 0)`),
    uniqueIndex('job_lines_quoted_unique').on(t.bookingId, t.quotationLineId).where(sql`${t.quotationLineId} is not null`),
    index('job_lines_booking_idx').on(t.bookingId),
  ],
);

/**
 * Pass 12, 1.4 (0136): the client's measurement book against the job's lines. A sheet is verified
 * (JM/{fy}/{seq}) by an owner or a manager who did not make it; 1.5 files the client's signed copy.
 */
export const jobMeasurements = pgTable(
  'job_measurements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique('job_measurements_doc_no_unique'),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    projectId: uuid('project_id').notNull().references(() => projects.id),
    measuredOn: date('measured_on').notNull(),
    note: text('note'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    /** 1.5: the client's signed sheet, filed in Documents. */
    signedDocumentId: uuid('signed_document_id').references(() => dmsDocuments.id),
    signedBy: uuid('signed_by').references(() => users.id),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    ...created(),
  },
  (t) => [
    statusCheck('job_measurements_status_check', t.status),
    check('job_measurements_numbered_check', sql`${t.status} <> 'posted' or (${t.docNo} is not null and ${t.verifiedAt} is not null)`),
    check('job_measurements_signed_check', sql`((${t.signedDocumentId} is null) = (${t.signedAt} is null)) and ((${t.signedAt} is null) = (${t.signedBy} is null)) and (${t.signedDocumentId} is null or ${t.status} = 'posted')`),
    check('job_measurements_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
    uniqueIndex('job_measurements_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    index('job_measurements_booking_idx').on(t.bookingId, t.status),
  ],
);

/** Pass 12, 1.4 (0136): a sheet's rows, each on one job line; the quantity is worked out by the API. */
export const jobMeasurementRows = pgTable(
  'job_measurement_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    measurementId: uuid('measurement_id').notNull().references(() => jobMeasurements.id),
    rowNo: integer('row_no').notNull(),
    jobLineId: uuid('job_line_id').notNull().references(() => jobLines.id),
    place: text('place'),
    nos: numeric('nos', { precision: 12, scale: 3 }).notNull().default('1'),
    length: numeric('length', { precision: 12, scale: 3 }),
    breadth: numeric('breadth', { precision: 12, scale: 3 }),
    height: numeric('height', { precision: 12, scale: 3 }),
    /** Signed: a deduction is negative. */
    qty: area('qty').notNull(),
    deduction: boolean('deduction').notNull().default(false),
  },
  (t) => [
    unique('job_measurement_rows_row_unique').on(t.measurementId, t.rowNo),
    check('job_measurement_rows_sign_check', sql`(${t.deduction} and ${t.qty} < 0) or (not ${t.deduction} and ${t.qty} > 0)`),
    index('job_measurement_rows_line_idx').on(t.jobLineId),
  ],
);

/**
 * Pass 12, 2.2 (0140): a works booking's running bills (and, 2.4, its final bill). Each raised a draft
 * sales invoice through the invoice path; it is live while that invoice is not cancelled.
 */
export const worksBills = pgTable(
  'works_bills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    /** 1, 2, 3 … per booking; the invoice keeps its own SI number. */
    billNo: integer('bill_no').notNull(),
    kind: text('kind', { enum: ['running', 'final'] }).notNull(),
    billDate: date('bill_date').notNull(),
    salesInvoiceId: uuid('sales_invoice_id').notNull().unique().references(() => salesInvoices.id),
    /** The line amounts before GST. */
    grossPaise: money('gross_paise'),
    advanceRecoveredPaise: money('advance_recovered_paise').default(0),
    /** Gross less recovered: the invoice's taxable value. */
    taxablePaise: money('taxable_paise'),
    /** Why it was billed before the client signed the sheet (1.5). */
    unsignedReason: text('unsigned_reason'),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('works_bills_no_unique').on(t.bookingId, t.billNo),
    check('works_bills_kind_check', sql`${t.kind} in ('running','final')`),
    check('works_bills_amounts_check', sql`${t.grossPaise} > 0 and ${t.advanceRecoveredPaise} >= 0 and ${t.taxablePaise} = ${t.grossPaise} - ${t.advanceRecoveredPaise} and ${t.taxablePaise} > 0`),
    check('works_bills_unsigned_check', sql`${t.unsignedReason} is null or length(btrim(${t.unsignedReason})) between 5 and 300`),
    check('works_bills_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
    uniqueIndex('works_bills_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
  ],
);

/** Pass 12, 2.2 (0140): the job lines and quantities a works bill took. */
export const worksBillLines = pgTable(
  'works_bill_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worksBillId: uuid('works_bill_id').notNull().references(() => worksBills.id),
    jobLineId: uuid('job_line_id').notNull().references(() => jobLines.id),
    qty: area('qty').notNull(),
    ratePaise: money('rate_paise'),
    amountPaise: money('amount_paise'),
    recoveredPaise: money('recovered_paise').default(0),
    /** Null when the advance covers the whole line. */
    invoiceLineNo: integer('invoice_line_no'),
  },
  (t) => [
    unique('works_bill_lines_line_unique').on(t.worksBillId, t.jobLineId),
    check('works_bill_lines_values_check', sql`${t.qty} > 0 and ${t.ratePaise} > 0 and ${t.amountPaise} > 0 and ${t.recoveredPaise} between 0 and ${t.amountPaise}`),
    index('works_bill_lines_job_line_idx').on(t.jobLineId),
  ],
);

/**
 * Pass 12, 2.4 (0141): the final account by trade of a works booking. Signed, its figures are
 * frozen in `snapshot`, and signing raises the final bill or the credit notes as drafts.
 */
export const worksFinalAccounts = pgTable(
  'works_final_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').notNull().unique().references(() => bookings.id),
    status: text('status', { enum: ['draft', 'signed'] }).notNull().default('draft'),
    note: text('note'),
    signedDocumentId: uuid('signed_document_id').references(() => dmsDocuments.id),
    signedOn: date('signed_on'),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>(),
    finalBillId: uuid('final_bill_id').references(() => worksBills.id),
    /** Pass 13 T-2 (0159): the agreed credits the signature counted; null before 0159 (every agreed credit counts). */
    signedCreditIds: uuid('signed_credit_ids').array(),
    ...created(),
  },
  (t) => [
    check('works_final_accounts_status_check', sql`${t.status} in ('draft','signed')`),
    check('works_final_accounts_signed_check', sql`${t.status} <> 'signed' or (${t.signedDocumentId} is not null and ${t.signedOn} is not null and ${t.snapshot} is not null)`),
  ],
);

/** Pass 12, 2.4 (0141): a job line's final quantity, as saved before signing. */
export const worksFinalAccountLines = pgTable(
  'works_final_account_lines',
  {
    finalAccountId: uuid('final_account_id').notNull().references(() => worksFinalAccounts.id),
    jobLineId: uuid('job_line_id').notNull().references(() => jobLines.id),
    finalQty: area('final_qty').notNull(),
    note: text('note'),
  },
  (t) => [primaryKey({ columns: [t.finalAccountId, t.jobLineId] }), check('works_final_account_lines_qty_check', sql`${t.finalQty} >= 0`)],
);

/** Pass 12, 2.4 (0141): the credit notes a signed final account raised. */
export const worksFinalAccountCreditNotes = pgTable(
  'works_final_account_credit_notes',
  {
    finalAccountId: uuid('final_account_id').notNull().references(() => worksFinalAccounts.id),
    creditNoteId: uuid('credit_note_id').notNull().unique().references(() => salesCreditNotes.id),
  },
  (t) => [primaryKey({ columns: [t.finalAccountId, t.creditNoteId] })],
);

/** Review I-2: the demand signing raised for an agreed lump-sum extra not yet demanded; reopening discards it. */
export const worksFinalAccountExtras = pgTable(
  'works_final_account_extras',
  {
    finalAccountId: uuid('final_account_id').notNull().references(() => worksFinalAccounts.id),
    extraId: uuid('extra_id').notNull().references(() => bookingExtras.id),
    salesInvoiceId: uuid('sales_invoice_id').notNull().unique().references(() => salesInvoices.id),
  },
  (t) => [primaryKey({ columns: [t.finalAccountId, t.salesInvoiceId] })],
);

/**
 * Pass 13 T-1 (0159): the owner's check of an old invoice of the client in an approved opening's dues,
 * on the works job's own site, entered for a day on or after the booking date. Once per booking and
 * invoice, with the owner's reason; signing the final account by trade waits for it.
 */
export const worksOldInvoiceAcks = pgTable(
  'works_old_invoice_acks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    openingRowId: uuid('opening_row_id').notNull().references(() => openingBalanceRows.id),
    docNo: text('doc_no'),
    reason: text('reason').notNull(),
    requestId: uuid('request_id').notNull(),
    acknowledgedBy: uuid('acknowledged_by').notNull().references(() => users.id),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('works_old_invoice_acks_booking_row_key').on(t.bookingId, t.openingRowId),
    check('works_old_invoice_acks_reason_check', sql`char_length(btrim(${t.reason})) between 5 and 300`),
    index('works_old_invoice_acks_request_idx').on(t.bookingId, t.requestId),
  ],
);

/** Pass 13, 2.1 (0168): the optional lines of a works quotation the client took at booking. */
export const bookingChosenOptions = pgTable(
  'booking_chosen_options',
  {
    bookingId: uuid('booking_id').notNull().references(() => bookings.id),
    quotationLineId: uuid('quotation_line_id').notNull().references(() => quotationLines.id),
  },
  (t) => [primaryKey({ columns: [t.bookingId, t.quotationLineId] })],
);

/** Pass 13, 2.4 (0170): a call about an unpaid demand, with an optional promise. Never edited. */
export const collectionNotes = pgTable(
  'collection_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    salesInvoiceId: uuid('sales_invoice_id').notNull().references(() => salesInvoices.id),
    note: text('note').notNull(),
    promisedOn: date('promised_on'),
    promisedPaise: bigint('promised_paise', { mode: 'number' }),
    nextCallOn: date('next_call_on'),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('collection_notes_invoice_idx').on(t.salesInvoiceId, t.createdAt),
    uniqueIndex('collection_notes_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    check('collection_notes_promise_check', sql`(${t.promisedOn} is null) = (${t.promisedPaise} is null) and (${t.promisedPaise} is null or ${t.promisedPaise} > 0)`),
    check('collection_notes_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
  ],
);

export const INSTRUMENT_KINDS = ['cheque', 'dd'] as const;
export const INSTRUMENT_STATUSES = ['in_hand', 'deposited', 'cleared', 'returned'] as const;

/** Pass 13, 2.5 (0171): a client's cheque or demand draft, from in hand to cleared or returned. */
export const receiptInstruments = pgTable(
  'receipt_instruments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id').references(() => bookings.id),
    partyId: uuid('party_id').notNull().references(() => parties.id),
    kind: text('kind', { enum: INSTRUMENT_KINDS }).notNull(),
    number: text('number').notNull(),
    drawnOn: text('drawn_on').notNull(),
    chequeDate: date('cheque_date').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    status: text('status', { enum: INSTRUMENT_STATUSES }).notNull().default('in_hand'),
    voucherId: uuid('voucher_id').references(() => vouchers.id),
    depositedOn: date('deposited_on'),
    returnedOn: date('returned_on'),
    returnReason: text('return_reason'),
    reversalEntryId: uuid('reversal_entry_id'),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('receipt_instruments_number_unique').on(t.partyId, t.drawnOn, t.number),
    uniqueIndex('receipt_instruments_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    index('receipt_instruments_voucher_idx').on(t.voucherId),
    check('receipt_instruments_kind_check', sql`${t.kind} in ('cheque','dd')`),
    check('receipt_instruments_status_check', sql`${t.status} in ('in_hand','deposited','cleared','returned')`),
    check('receipt_instruments_amount_check', sql`${t.amountPaise} > 0`),
    check(
      'receipt_instruments_flow_check',
      sql`(${t.status} = 'in_hand') = (${t.voucherId} is null) and (${t.status} <> 'returned' or (${t.returnedOn} is not null and ${t.returnReason} is not null))`,
    ),
    check('receipt_instruments_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} ~ '^[0-9a-f]{64}$')`),
  ],
);

/** Pass 13, 2.6 (0172): one ask for a referral after a job, due 7 days after it ends. */
export const afterJobAsks = pgTable(
  'after_job_asks',
  {
    partyId: uuid('party_id').notNull().references(() => parties.id),
    bookingId: uuid('booking_id').primaryKey().references(() => bookings.id),
    dueOn: date('due_on').notNull(),
    doneAt: timestamp('done_at', { withTimezone: true }),
    doneBy: uuid('done_by').references(() => users.id),
    /** Not asked, and why (the client was asked within 6 months). */
    skippedReason: text('skipped_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('after_job_asks_party_idx').on(t.partyId, t.dueOn)],
);

/**
 * Pass 13, 2.8 (research J2): a charge paid for the buyer (stamp duty, registry fee, an electricity
 * deposit) on the buyer's written authority (a Documents entry under the buyer). Received to 2190
 * and paid out from it by a payment voucher; never revenue, GST or the agreement value.
 */
export const bookingPassThrough = pgTable(
  'booking_pass_through',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id),
    what: text('what').notNull(),
    paidTo: text('paid_to').notNull(),
    amountPaise: money('amount_paise'),
    authorityDocumentId: uuid('authority_document_id')
      .notNull()
      .references(() => dmsDocuments.id),
    paidVoucherId: uuid('paid_voucher_id').references(() => vouchers.id),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnBy: uuid('withdrawn_by').references(() => users.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('booking_pass_through_amount_check', sql`${t.amountPaise} > 0`),
    check('booking_pass_through_text_check', sql`length(btrim(${t.what})) between 3 and 120 and length(btrim(${t.paidTo})) between 3 and 120`),
    check('booking_pass_through_withdrawn_check', sql`(${t.withdrawnAt} is null) = (${t.withdrawnBy} is null)`),
    index('booking_pass_through_booking_idx').on(t.bookingId),
    uniqueIndex('booking_pass_through_voucher_unique').on(t.paidVoucherId).where(sql`${t.paidVoucherId} is not null`),
  ],
);
