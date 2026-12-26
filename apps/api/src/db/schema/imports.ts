import { sql } from 'drizzle-orm';
import { check, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.js';

/** Pass 11, 1.6 (migration 0115): one row per list brought in, so a retry answers the first run. */
export const importRuns = pgTable(
  'import_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    scope: text('scope'),
    requestId: uuid('request_id').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    rowsTotal: integer('rows_total').notNull(),
    rowsAdded: integer('rows_added').notNull(),
    rowsSkipped: integer('rows_skipped').notNull(),
    result: jsonb('result').notNull(),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('import_runs_request_unique').on(t.createdBy, t.requestId),
    check('import_runs_kind_check', sql`${t.kind} in ('items','parties','labourers','opening_stock','rate_card','trade_rates')`),
    check('import_runs_fingerprint_check', sql`${t.requestFingerprint} ~ '^[0-9a-f]{64}$'`),
    check('import_runs_counts_check', sql`${t.rowsAdded} >= 0 and ${t.rowsSkipped} >= 0 and ${t.rowsAdded} + ${t.rowsSkipped} <= ${t.rowsTotal}`),
  ],
);
