import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { projects } from './masters.js';
import { DOC_STATUSES, vouchers } from './vouchers.js';

const money = (name: string) => bigint(name, { mode: 'number' }).notNull();

export const JV_STATUSES = ['negotiation', 'active', 'closed', 'terminated'] as const;
export const JV_SHARE_MODELS = ['area', 'revenue'] as const;
export const TRANCHE_KINDS = ['deposit', 'advance'] as const;
export const AUTHORITY_STATUSES = ['not_started', 'applied', 'granted', 'refused', 'not_required'] as const;

/** A joint-venture agreement over one land parcel. */
export const jvAgreements = pgTable(
  'jv_agreements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    village: text('village').notNull(),
    tehsil: text('tehsil'),
    district: text('district').notNull(),
    khasraNos: text('khasra_nos').notNull(),
    areaSqft: numeric('area_sqft', { precision: 14, scale: 3 }).notNull(),
    shareModel: text('share_model', { enum: JV_SHARE_MODELS }).notNull(),
    ownerShareBps: integer('owner_share_bps').notNull(),
    depositPaise: money('deposit_paise').default(0),
    advancePaise: money('advance_paise').default(0),
    agreementDate: date('agreement_date'),
    status: text('status', { enum: JV_STATUSES }).notNull().default('negotiation'),
    projectId: uuid('project_id').references(() => projects.id),
    notes: text('notes'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('jv_agreements_status_check', sql`${t.status} in ('negotiation', 'active', 'closed', 'terminated')`),
    check('jv_agreements_share_model_check', sql`${t.shareModel} in ('area', 'revenue')`),
    check('jv_agreements_share_check', sql`${t.ownerShareBps} >= 0 and ${t.ownerShareBps} <= 10000`),
    check('jv_agreements_money_check', sql`${t.depositPaise} >= 0 and ${t.advancePaise} >= 0`),
  ],
);

export const jvLandowners = pgTable(
  'jv_landowners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agreementId: uuid('agreement_id')
      .notNull()
      .references(() => jvAgreements.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    phone: text('phone'),
    pan: text('pan'),
    address: text('address'),
    shareBps: integer('share_bps').notNull(),
  },
  (t) => [unique('jv_landowners_line_unique').on(t.agreementId, t.lineNo), check('jv_landowners_share_check', sql`${t.shareBps} >= 0 and ${t.shareBps} <= 10000`)],
);

/** A scheduled payment to the landowners; paid through payment vouchers (part payments allowed). */
export const jvTranches = pgTable(
  'jv_tranches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agreementId: uuid('agreement_id')
      .notNull()
      .references(() => jvAgreements.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: TRANCHE_KINDS }).notNull(),
    amountPaise: money('amount_paise'),
    dueDate: date('due_date'),
    /** Approval kinds that must be signed off before a payout (the tranche gate). */
    requires: jsonb('requires').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('jv_tranches_kind_check', sql`${t.kind} in ('deposit', 'advance')`),
    check('jv_tranches_amount_check', sql`${t.amountPaise} > 0`),
    index('jv_tranches_agreement_idx').on(t.agreementId),
  ],
);

export const jvTranchePayments = pgTable(
  'jv_tranche_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    trancheId: uuid('tranche_id')
      .notNull()
      .references(() => jvTranches.id),
    voucherId: uuid('voucher_id')
      .notNull()
      .unique()
      .references(() => vouchers.id),
    amountPaise: money('amount_paise'),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('jv_tranche_payments_amount_check', sql`${t.amountPaise} > 0`),
    check('jv_tranche_payments_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} is not null)`),
    index('jv_tranche_payments_tranche_idx').on(t.trancheId),
    uniqueIndex('jv_tranche_payments_request_unique').on(t.trancheId, t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
  ],
);

/**
 * One due-diligence / statutory approval of a JV parcel. `authority_status` is where it stands
 * with the authority; `status` is the internal document-gated sign-off (draft → submitted →
 * verified by a manager → posted when the owner signs; doc_no is the sign-off number).
 */
export const jvApprovals = pgTable(
  'jv_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agreementId: uuid('agreement_id')
      .notNull()
      .references(() => jvAgreements.id),
    kind: text('kind').notNull(),
    label: text('label').notNull(),
    authorityStatus: text('authority_status', { enum: AUTHORITY_STATUSES }).notNull().default('not_started'),
    authority: text('authority'),
    refNo: text('ref_no'),
    appliedOn: date('applied_on'),
    grantedOn: date('granted_on'),
    validUntil: date('valid_until'),
    notes: text('notes'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    docNo: text('doc_no').unique(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('jv_approvals_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('jv_approvals_authority_check', sql`${t.authorityStatus} in ('not_started', 'applied', 'granted', 'refused', 'not_required')`),
    check('jv_approvals_signed_check', sql`${t.status} <> 'posted' or ${t.docNo} is not null`),
    index('jv_approvals_agreement_idx').on(t.agreementId),
  ],
);
