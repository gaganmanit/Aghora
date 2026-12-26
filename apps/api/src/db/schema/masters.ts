import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const PROJECT_TYPES = ['turnkey', 'development'] as const;
export const GST_SCHEMES = ['works_with_credit', 'residential_no_credit', 'land_sale'] as const;
export const PROJECT_STATUSES = ['active', 'closed'] as const;
export const PARTY_TYPES = ['client', 'vendor', 'contractor', 'labour', 'partner'] as const;
export type PartyType = (typeof PARTY_TYPES)[number];

/**
 * jsonb holding any JSON value. Unlike drizzle's `jsonb`, it does not re-parse a value
 * that is a JSON string (drizzle would turn the stored string "23" into the number 23).
 */
const jsonValue = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => 'jsonb',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => value, // node-postgres already parsed the jsonb
});

/** Key/value company settings; `value` is any JSON (including JSON null). */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonValue('value').notNull(),
});

export const VERIFICATION_STATUSES = ['unverified', 'verified', 'rejected'] as const;

export const parties = pgTable(
  'parties',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type', { enum: PARTY_TYPES }).notNull(),
    name: text('name').notNull(),
    gstin: text('gstin'),
    pan: text('pan'),
    stateCode: text('state_code'),
    phone: text('phone'),
    address: text('address'),
    bank: jsonb('bank'),
    trade: text('trade'),
    dailyRatePaise: bigint('daily_rate_paise', { mode: 'number' }),
    profitShareBps: integer('profit_share_bps'),
    /** Labour: skill for the minimum wage check (Pass 8, 4.2). */
    skill: text('skill', { enum: ['unskilled', 'semi_skilled', 'skilled', 'highly_skilled'] }),
    /** Vendors: name over the shop, credit allowed, and the last physical verification. */
    tradeName: text('trade_name'),
    creditDays: integer('credit_days'),
    /** Pass 7, 3.6: micro, small or medium enterprise (Udyam), for the 45-day payment watch. */
    msmeType: text('msme_type', { enum: ['micro', 'small', 'medium'] }),
    udyamNo: text('udyam_no'),
    verificationStatus: text('verification_status', { enum: VERIFICATION_STATUSES }).notNull().default('unverified'),
    /** The verification visit that set the status (null after a reset or before any visit). */
    verificationId: uuid('verification_id'),
    /** Opaque token invalidating visits after identity changes or a recorded decision. */
    verificationRevision: uuid('verification_revision'),
    /** Pass 9, 1.8 (0079): last confirmed active on the GST portal, and by whom (FK to users in the migration). Cleared when the GSTIN changes. */
    gstinCheckedOn: date('gstin_checked_on'),
    gstinCheckedBy: uuid('gstin_checked_by'),
    /** Pass 13, 1.7 (0166): the language share texts go out in ('en' or 'hi'). */
    language: text('language', { enum: ['en', 'hi'] }).notNull().default('en'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('parties_language_check', sql`${t.language} in ('en', 'hi')`),
    check('parties_type_check', sql`${t.type} in ('client', 'vendor', 'contractor', 'labour', 'partner')`),
    check('parties_daily_rate_check', sql`${t.dailyRatePaise} is null or ${t.dailyRatePaise} >= 0`),
    check('parties_msme_type_check', sql`${t.msmeType} is null or ${t.msmeType} in ('micro', 'small', 'medium')`),
    check('parties_udyam_no_check', sql`${t.udyamNo} is null or ${t.udyamNo} ~ '^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$'`),
    check('parties_credit_days_check', sql`${t.creditDays} is null or (${t.creditDays} >= 0 and ${t.creditDays} <= 365)`),
    check('parties_verification_status_check', sql`${t.verificationStatus} in ('unverified', 'verified', 'rejected')`),
    check(
      'parties_profit_share_check',
      sql`${t.profitShareBps} is null or (${t.profitShareBps} >= 0 and ${t.profitShareBps} <= 10000)`,
    ),
  ],
);

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    type: text('type', { enum: PROJECT_TYPES }).notNull(),
    clientPartyId: uuid('client_party_id').references(() => parties.id),
    siteAddress: text('site_address').notNull(),
    stateCode: text('state_code').notNull(),
    geofenceLat: doublePrecision('geofence_lat'),
    geofenceLng: doublePrecision('geofence_lng'),
    geofenceRadiusM: integer('geofence_radius_m'),
    status: text('status', { enum: PROJECT_STATUSES }).notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** Pass 8, 2.5: a development project's RERA registration number. */
    reraNo: text('rera_no'),
    /** Pass 8, 2.5: the bank ledger (under 1120) holding 70% of allottees' money; references accounts. */
    reraAccountId: uuid('rera_account_id'),
    /** Pass 9, 2.6: the day the RERA account was designated; money counts from it. */
    reraAccountFrom: date('rera_account_from'),
    /** Pass 11, 2.5: why a development project is exempt from RERA registration (the owner's words). */
    reraExemptReason: text('rera_exempt_reason'),
    /** Pass 11, 2.5: the filed paper for the exemption, if there is one; references dms_documents. */
    reraExemptDocumentId: uuid('rera_exempt_document_id'),
    /** Pass 13, 2.7: how GST works on the project's sales (CA to confirm); null keeps today's rules. */
    gstScheme: text('gst_scheme', { enum: GST_SCHEMES }),
  },
  (t) => [
    check('projects_type_check', sql`${t.type} in ('turnkey', 'development')`),
    check('projects_status_check', sql`${t.status} in ('active', 'closed')`),
    /** Review M-3 (0075): one RERA account per project. */
    uniqueIndex('projects_rera_account_unique').on(t.reraAccountId).where(sql`${t.reraAccountId} is not null`),
    check('projects_gst_scheme_check', sql`${t.gstScheme} is null or ${t.gstScheme} in ('works_with_credit', 'residential_no_credit', 'land_sale')`),
    check('projects_rera_exempt_reason_check', sql`${t.reraExemptReason} is null or length(btrim(${t.reraExemptReason})) between 10 and 300`),
  ],
);
