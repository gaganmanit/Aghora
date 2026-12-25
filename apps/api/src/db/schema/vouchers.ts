import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { accounts, journalEntries } from './accounting.js';
import { users } from './identity.js';
import { dmsDocuments } from './dms.js';
import { parties, projects } from './masters.js';

export const VOUCHER_TYPES = ['payment', 'receipt', 'contra', 'journal'] as const;
export const DOC_STATUSES = ['draft', 'submitted', 'verified', 'posted', 'cancelled'] as const;

/**
 * The posting columns of a workflow document: `doc_no` and `journal_entry_id` are set
 * together, always when posted, never before; a cancelled document has them if it was
 * posted (and reversed), not if it was discarded as a draft.
 */
export function postedCheckSql(t: { status: SQLWrapper; docNo: SQLWrapper; journalEntryId: SQLWrapper }): SQL {
  return sql`(${t.docNo} is null) = (${t.journalEntryId} is null) and (${t.status} <> 'posted' or ${t.docNo} is not null) and (${t.status} not in ('draft', 'submitted', 'verified') or ${t.docNo} is null)`;
}

/**
 * Payment / receipt / contra / journal vouchers. Editable only in draft; on approval the
 * voucher is posted and `doc_no` is the journal entry's number.
 */
export const vouchers = pgTable(
  'vouchers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type', { enum: VOUCHER_TYPES }).notNull(),
    date: date('date').notNull(),
    narration: text('narration').notNull(),
    projectId: uuid('project_id').references(() => projects.id),
    /** Pass 8, 1.1: cheque or UTR number (payment, receipt and contra only), as typed. */
    instrumentRef: text('instrument_ref'),
    /** Review M-2 (0076): the bill a Pay voucher pays, so the bill is not cancelled while it waits. */
    payableKind: text('payable_kind', { enum: ['purchase_bill', 'ra_bill', 'work_order_advance'] }),
    payableId: uuid('payable_id'),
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
    check('vouchers_type_check', sql`${t.type} in ('payment', 'receipt', 'contra', 'journal')`),
    check('vouchers_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('vouchers_posted_check', postedCheckSql(t)),
    check('vouchers_instrument_ref_check', sql`${t.instrumentRef} is null or length(${t.instrumentRef}) between 1 and 40`),
    check(
      'vouchers_payable_check',
      sql`(${t.payableKind} is null and ${t.payableId} is null) or (${t.payableKind} in ('purchase_bill', 'ra_bill', 'work_order_advance') and ${t.payableId} is not null and ${t.type} = 'payment')`,
    ),
    index('vouchers_payable_idx').on(t.payableKind, t.payableId).where(sql`${t.payableId} is not null`),
    index('vouchers_status_idx').on(t.status),
    index('vouchers_date_idx').on(t.date),
  ],
);

export type Voucher = typeof vouchers.$inferSelect;

export const voucherLines = pgTable(
  'voucher_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => vouchers.id),
    lineNo: integer('line_no').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    partyId: uuid('party_id').references(() => parties.id),
    projectId: uuid('project_id').references(() => projects.id),
    debitPaise: bigint('debit_paise', { mode: 'number' }).notNull().default(0),
    creditPaise: bigint('credit_paise', { mode: 'number' }).notNull().default(0),
    narration: text('narration'),
  },
  (t) => [
    unique('voucher_lines_voucher_line_unique').on(t.voucherId, t.lineNo),
    check('voucher_lines_debit_check', sql`${t.debitPaise} >= 0`),
    check('voucher_lines_credit_check', sql`${t.creditPaise} >= 0`),
    check('voucher_lines_one_side_check', sql`(${t.debitPaise} > 0) <> (${t.creditPaise} > 0)`),
  ],
);

export type VoucherLineRow = typeof voucherLines.$inferSelect;

/**
 * Pass 12, 4.4: the bills one payment voucher is for, when it pays several (the voucher's own
 * `payable_kind` stays null). Settlement stays oldest first over the party's bills; these rows
 * keep each bill's amount checked on submit and approve, and stop a bill being cancelled while
 * the payment waits.
 */
export const voucherPayables = pgTable(
  'voucher_payables',
  {
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => vouchers.id),
    payableKind: text('payable_kind', { enum: ['purchase_bill', 'ra_bill'] }).notNull(),
    payableId: uuid('payable_id').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.voucherId, t.payableKind, t.payableId] }),
    check('voucher_payables_kind_check', sql`${t.payableKind} in ('purchase_bill','ra_bill')`),
    check('voucher_payables_amount_check', sql`${t.amountPaise} > 0`),
    index('voucher_payables_payable_idx').on(t.payableKind, t.payableId),
  ],
);

/** Pass 12, 4.4: the request id of a several-bill payment; a retry returns the first voucher. */
export const partyPaymentRequests = pgTable(
  'party_payment_requests',
  {
    requestId: uuid('request_id').primaryKey(),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    requestFingerprint: text('request_fingerprint').notNull(),
    voucherId: uuid('voucher_id')
      .notNull()
      .unique()
      .references(() => vouchers.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('party_payment_requests_fingerprint_check', sql`${t.requestFingerprint} ~ '^[0-9a-f]{64}$'`)],
);

/**
 * Pass 8, 1.4: the partners' year-end journal of a financial year ("26-27"), one per year,
 * with the working it was made from (interest, remuneration as deed and as booked, shares).
 */
export const partnerYearEnds = pgTable('partner_year_ends', {
  fy: text('fy').primaryKey(),
  voucherId: uuid('voucher_id')
    .notNull()
    .unique()
    .references(() => vouchers.id),
  computed: jsonb('computed').notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Pass 10, 1.7: one depreciation journal per financial year, with the sheet it was made from. */
export const depreciationRuns = pgTable('depreciation_runs', {
  fy: text('fy').primaryKey(),
  voucherId: uuid('voucher_id')
    .notNull()
    .unique()
    .references(() => vouchers.id),
  computed: jsonb('computed').notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Pass 10, 1.8: a party's reply to the balance confirmation as on a date. `balancePaise` is the
 * books' figure when it was recorded (signed as on the statement: what we owe a supplier or
 * contractor, what a client owes us). Confirmed needs the reply filed; differs needs a note.
 */
export const balanceConfirmations = pgTable(
  'balance_confirmations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    asOf: date('as_of').notNull(),
    balancePaise: bigint('balance_paise', { mode: 'number' }).notNull(),
    retentionPaise: bigint('retention_paise', { mode: 'number' }).notNull().default(0),
    status: text('status', { enum: ['confirmed', 'differs'] }).notNull(),
    replyDocumentId: uuid('reply_document_id').references(() => dmsDocuments.id),
    note: text('note'),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => users.id),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('balance_confirmations_status_check', sql`${t.status} in ('confirmed','differs')`),
    check('balance_confirmations_reply_check', sql`${t.status} <> 'confirmed' or ${t.replyDocumentId} is not null`),
    check('balance_confirmations_note_check', sql`${t.status} <> 'differs' or length(btrim(coalesce(${t.note}, ''))) >= 3`),
    unique('balance_confirmations_unique').on(t.partyId, t.asOf),
  ],
);
