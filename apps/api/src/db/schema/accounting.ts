import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { parties, projects } from './masters.js';

export const ACCOUNT_KINDS = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    /**
     * Set on the accounts the seed owns: the seed's canonical code for the role (e.g. '2170'
     * for Goods Received Not Billed). Code that posts to a system account finds it by this
     * key, never by `code`: when the canonical code was already taken by a user's ledger,
     * the seed put the system account on the next free code instead of overwriting it.
     */
    systemKey: text('system_key').unique(),
    name: text('name').notNull(),
    kind: text('kind', { enum: ACCOUNT_KINDS }).notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => accounts.id),
    isGroup: boolean('is_group').notNull().default(false),
    /** Comma list of party types whose sub-ledger this is, e.g. 'vendor,contractor'. */
    controlPartyType: text('control_party_type'),
    requiresProject: boolean('requires_project').notNull().default(false),
    isCashBank: boolean('is_cash_bank').notNull().default(false),
    /** Set for per-party ledgers (e.g. a partner's capital / current account). */
    partyId: uuid('party_id').references(() => parties.id),
    active: boolean('active').notNull().default(true),
    /** Pass 11, 1.2 (0114): a bank ledger's IFSC and the last digits of its account number. */
    bankIfsc: text('bank_ifsc'),
    bankLastDigits: text('bank_last_digits'),
  },
  (t) => [
    check('accounts_kind_check', sql`${t.kind} in ('asset', 'liability', 'equity', 'income', 'expense')`),
    check(
      'accounts_control_party_type_check',
      sql`${t.controlPartyType} is null or ${t.controlPartyType} ~ '^(client|vendor|contractor|labour|partner)(,(client|vendor|contractor|labour|partner))*$'`,
    ),
    index('accounts_parent_idx').on(t.parentId),
    check('accounts_bank_ifsc_check', sql`${t.bankIfsc} is null or ${t.bankIfsc} ~ '^[A-Z]{4}0[A-Z0-9]{6}$'`),
    check('accounts_bank_last_digits_check', sql`${t.bankLastDigits} is null or ${t.bankLastDigits} ~ '^[0-9]{4,6}$'`),
  ],
);

export type Account = typeof accounts.$inferSelect;

/** One row per month (first day of the month); locked months reject postings. */
export const fiscalPeriods = pgTable(
  'fiscal_periods',
  {
    month: date('month').primaryKey(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: uuid('locked_by').references(() => users.id),
  },
  (t) => [check('fiscal_periods_first_of_month_check', sql`extract(day from ${t.month}) = 1`)],
);

export const numberSeries = pgTable(
  'number_series',
  {
    prefix: text('prefix').notNull(),
    fy: text('fy').notNull(),
    next: integer('next').notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.prefix, t.fy] }), check('number_series_next_check', sql`${t.next} >= 1`)],
);

/** Append-only (trigger). Balanced per entry, checked at commit (deferred trigger). */
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entryNo: text('entry_no').notNull().unique(),
    fy: text('fy').notNull(),
    date: date('date').notNull(),
    narration: text('narration').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id'),
    /** An entry can be reversed at most once. */
    reversalOf: uuid('reversal_of')
      .unique()
      .references((): AnyPgColumn => journalEntries.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('journal_entries_date_idx').on(t.date), index('journal_entries_source_idx').on(t.sourceType, t.sourceId)],
);

/** Append-only (trigger). Exactly one of debit/credit is positive. */
export const journalLines = pgTable(
  'journal_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    partyId: uuid('party_id').references(() => parties.id),
    projectId: uuid('project_id').references(() => projects.id),
    debitPaise: bigint('debit_paise', { mode: 'number' }).notNull().default(0),
    creditPaise: bigint('credit_paise', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    check('journal_lines_debit_check', sql`${t.debitPaise} >= 0`),
    check('journal_lines_credit_check', sql`${t.creditPaise} >= 0`),
    check('journal_lines_one_side_check', sql`(${t.debitPaise} > 0) <> (${t.creditPaise} > 0)`),
    index('journal_lines_entry_idx').on(t.entryId),
    index('journal_lines_account_idx').on(t.accountId),
    index('journal_lines_party_idx').on(t.partyId),
    index('journal_lines_project_idx').on(t.projectId),
  ],
);

/** Pass 11, 1.1: the firm's one opening document (0113). Posts once, as OB/{fy}/{seq}, on approval. */
export const openingBalances = pgTable(
  'opening_balances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    asOf: date('as_of').notNull(),
    status: text('status', { enum: ['draft', 'submitted', 'verified', 'posted', 'cancelled'] }).notNull().default('draft'),
    journalEntryId: uuid('journal_entry_id')
      .unique()
      .references(() => journalEntries.id),
    note: text('note'),
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
  },
  (t) => [
    check('opening_balances_status_check', sql`${t.status} in ('draft','submitted','verified','posted','cancelled')`),
    check('opening_balances_posted_check', sql`${t.status} <> 'posted' or (${t.journalEntryId} is not null and ${t.docNo} is not null)`),
  ],
);

/** Pass 11, 1.1: one amount of the opening, in one section (0113). Both sides may be zero. */
export const openingBalanceRows = pgTable(
  'opening_balance_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => openingBalances.id),
    section: text('section').notNull(),
    lineNo: integer('line_no').notNull(),
    accountId: uuid('account_id').references(() => accounts.id),
    partyId: uuid('party_id').references(() => parties.id),
    projectId: uuid('project_id').references(() => projects.id),
    debitPaise: bigint('debit_paise', { mode: 'number' }).notNull().default(0),
    creditPaise: bigint('credit_paise', { mode: 'number' }).notNull().default(0),
    docNo: text('doc_no'),
    docDate: date('doc_date'),
    ref: jsonb('ref').$type<Record<string, unknown>>().notNull().default({}),
    note: text('note'),
  },
  (t) => [index('opening_balance_rows_opening_idx').on(t.openingId, t.section)],
);
