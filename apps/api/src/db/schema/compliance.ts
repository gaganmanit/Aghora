import { sql } from 'drizzle-orm';
import { bigint, check, date, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { dmsDocuments } from './dms.js';
import { users } from './identity.js';
import { parties } from './masters.js';

/** Pass 8, 4.6: a monthly return filed or TDS deposited, with its ARN or challan number. */
export const complianceFilings = pgTable(
  'compliance_filings',
  {
    kind: text('kind', { enum: ['gstr1', 'gstr3b', 'tds_deposit', 'tds_return', 'iff', 'advance_tax'] }).notNull(),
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
    check('compliance_filings_kind_check', sql`${t.kind} in ('gstr1', 'gstr3b', 'tds_deposit', 'tds_return', 'iff', 'advance_tax')`),
    check('compliance_filings_period_check', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2]|Q[1-4])$'`),
    check('compliance_filings_reference_check', sql`length(trim(${t.reference})) >= 3`),
  ],
);

/** Pass 10, 4.6 (migration 0111): one TDS certificate to give per deductee of a filed quarter. */
export const tdsCertificates = pgTable(
  'tds_certificates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** YYYY-Qn, the financial-year quarter. */
    quarter: text('quarter').notNull(),
    partyId: uuid('party_id').references(() => parties.id),
    deductee: text('deductee').notNull(),
    pan: text('pan'),
    tdsPaise: bigint('tds_paise', { mode: 'number' }).notNull(),
    dueOn: date('due_on').notNull(),
    givenOn: date('given_on'),
    documentId: uuid('document_id').references(() => dmsDocuments.id),
    givenBy: uuid('given_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check('tds_certificates_quarter_check', sql`${t.quarter} ~ '^[0-9]{4}-Q[1-4]$'`),
    check('tds_certificates_given_check', sql`(${t.givenOn} is null) = (${t.documentId} is null)`),
    unique('tds_certificates_unique').on(t.quarter, t.partyId),
  ],
);

/** Pass 10, 4.7 (migration 0111): the firm's own dates typed from the CA (audit, income-tax return, GST annual return). */
export const complianceOwnDates = pgTable(
  'compliance_own_dates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    dueOn: date('due_on').notNull(),
    note: text('note'),
    doneOn: date('done_on'),
    doneNote: text('done_note'),
    doneBy: uuid('done_by').references(() => users.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check('compliance_own_dates_title_check', sql`length(btrim(${t.title})) between 3 and 120`),
    check('compliance_own_dates_done_check', sql`(${t.doneOn} is null) = (${t.doneNote} is null)`),
  ],
);
