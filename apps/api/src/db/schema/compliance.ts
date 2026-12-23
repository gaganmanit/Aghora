import { sql } from 'drizzle-orm';
import { check, date, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.js';

/** Pass 8, 4.6: a monthly return filed or TDS deposited, with its ARN or challan number. */
export const complianceFilings = pgTable(
  'compliance_filings',
  {
    kind: text('kind', { enum: ['gstr1', 'gstr3b', 'tds_deposit', 'tds_return', 'iff'] }).notNull(),
    /** The month the return or deposit is for, YYYY-MM, or the quarter, YYYY-Qn (Pass 9, 4.5). */
    period: text('period').notNull(),
    filedOn: date('filed_on').notNull(),
    reference: text('reference').notNull(),
    filedBy: uuid('filed_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ name: 'compliance_filings_pk', columns: [t.kind, t.period] }),
    check('compliance_filings_kind_check', sql`${t.kind} in ('gstr1', 'gstr3b', 'tds_deposit', 'tds_return', 'iff')`),
    check('compliance_filings_period_check', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2]|Q[1-4])$'`),
    check('compliance_filings_reference_check', sql`length(trim(${t.reference})) >= 3`),
  ],
);
