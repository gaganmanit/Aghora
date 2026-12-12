import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { accounts } from './accounting.js';
import { users } from './identity.js';
import { vouchers } from './vouchers.js';

/** One CSV bank statement imported for a bank ledger (a cash/bank account). */
export const bankStatements = pgTable(
  'bank_statements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    fileName: text('file_name'),
    /** The column mapping used (kept so the next import of the same bank can reuse it). */
    mapping: jsonb('mapping').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    lineCount: integer('line_count').notNull(),
    duplicateCount: integer('duplicate_count').notNull().default(0),
    /** The last running balance in the file, when it has a balance column. */
    closingBalancePaise: bigint('closing_balance_paise', { mode: 'number' }),
    importedBy: uuid('imported_by')
      .notNull()
      .references(() => users.id),
    importedAt: timestamp('imported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('bank_statements_account_idx').on(t.accountId)],
);

/**
 * A statement line. amount_paise > 0 is money into the account. `fingerprint` (date, amount,
 * ref, narration) stops the same line coming in twice from overlapping statements.
 */
export const bankStatementLines = pgTable(
  'bank_statement_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    statementId: uuid('statement_id')
      .notNull()
      .references(() => bankStatements.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    rowNo: integer('row_no').notNull(),
    date: date('date').notNull(),
    description: text('description').notNull(),
    ref: text('ref'),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    balancePaise: bigint('balance_paise', { mode: 'number' }),
    fingerprint: text('fingerprint').notNull(),
    status: text('status').notNull().default('unmatched'),
    /**
     * The book line it is reconciled with (status matched). Deliberately no foreign key:
     * journal_lines must stay unreferenced so its append-only TRUNCATE guard fires first
     * (journal lines are never deleted, so the id cannot dangle).
     */
    journalLineId: uuid('journal_line_id').unique(),
    matchedBy: uuid('matched_by').references(() => users.id),
    matchedAt: timestamp('matched_at', { withTimezone: true }),
    /** auto (the matcher) or manual. */
    matchMethod: text('match_method'),
    /** A voucher raised for this line (status voucher_pending until it is approved and matched). */
    voucherId: uuid('voucher_id').references(() => vouchers.id),
    ignoreReason: text('ignore_reason'),
  },
  (t) => [
    unique('bank_statement_lines_account_fingerprint_unique').on(t.accountId, t.fingerprint),
    check('bank_statement_lines_status_check', sql`${t.status} in ('unmatched', 'matched', 'voucher_pending', 'ignored')`),
    check('bank_statement_lines_amount_check', sql`${t.amountPaise} <> 0`),
    check('bank_statement_lines_matched_check', sql`(${t.status} = 'matched') = (${t.journalLineId} is not null)`),
    index('bank_statement_lines_account_date_idx').on(t.accountId, t.date),
  ],
);
