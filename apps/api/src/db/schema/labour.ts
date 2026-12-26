import { sql } from 'drizzle-orm';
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
  uuid,
} from 'drizzle-orm/pg-core';
import { journalEntries } from './accounting.js';
import { users } from './identity.js';
import { parties, projects } from './masters.js';
import { DOC_STATUSES, postedCheckSql, vouchers } from './vouchers.js';
import { projectTasks } from './site.js';

export const ATTENDANCE_STATUSES = ['P', 'H', 'A'] as const;

const money = (name: string) => bigint(name, { mode: 'number' }).notNull();

/**
 * Wage sheets: a project's direct-labour wages for a date range, built from unbilled
 * attendance. On approval the sheet is posted (WS series) and `doc_no` is the journal
 * entry's number. `hours_per_day` and `ot_multiplier` are the settings used for its lines.
 */
export const wageSheets = pgTable(
  'wage_sheets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    hoursPerDay: numeric('hours_per_day').notNull(),
    otMultiplier: numeric('ot_multiplier').notNull(),
    totalPaise: money('total_paise'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    docNo: text('doc_no').unique(),
    journalEntryId: uuid('journal_entry_id')
      .unique()
      .references(() => journalEntries.id),
    /** The one payment voucher that pays the sheet (Pass 7, 4.5); a discarded one is replaced. */
    paymentVoucherId: uuid('payment_voucher_id').references(() => vouchers.id),
    /**
     * The sheet existed before Pass 7 (migration 0055), when wages were paid by ordinary vouchers
     * not linked to the sheet: "Pay" needs the owner to confirm after seeing earlier payments.
     */
    legacyPayment: boolean('legacy_payment').notNull().default(false),
    /**
     * For a `legacyPayment` sheet: the owner who confirmed the earlier payments to its labourers
     * were checked, and when (re-review N-2, migration 0057). After that anyone who makes payment
     * vouchers can press Pay, and the voucher is approved as usual.
     */
    earlierPaymentsConfirmedBy: uuid('earlier_payments_confirmed_by').references(() => users.id),
    earlierPaymentsConfirmedAt: timestamp('earlier_payments_confirmed_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('wage_sheets_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('wage_sheets_posted_check', postedCheckSql(t)),
    check('wage_sheets_range_check', sql`${t.fromDate} <= ${t.toDate}`),
    check('wage_sheets_total_check', sql`${t.totalPaise} > 0`),
    index('wage_sheets_status_idx').on(t.status),
    index('wage_sheets_project_idx').on(t.projectId),
  ],
);

export type WageSheet = typeof wageSheets.$inferSelect;

/** One labourer's line on a wage sheet; the daily rate is a snapshot taken when the sheet was built. */
export const wageSheetLines = pgTable(
  'wage_sheet_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sheetId: uuid('sheet_id')
      .notNull()
      .references(() => wageSheets.id),
    lineNo: integer('line_no').notNull(),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    presentDays: integer('present_days').notNull(),
    halfDays: integer('half_days').notNull(),
    days: numeric('days', { precision: 6, scale: 1 }).notNull(),
    otHours: numeric('ot_hours', { precision: 7, scale: 1 }).notNull(),
    dailyRatePaise: money('daily_rate_paise'),
    otPaise: money('ot_paise'),
    amountPaise: money('amount_paise'),
  },
  (t) => [
    unique('wage_sheet_lines_sheet_line_unique').on(t.sheetId, t.lineNo),
    unique('wage_sheet_lines_sheet_party_unique').on(t.sheetId, t.partyId),
    check(
      'wage_sheet_lines_amounts_check',
      sql`${t.presentDays} >= 0 and ${t.halfDays} >= 0 and ${t.dailyRatePaise} >= 0 and ${t.otPaise} >= 0 and ${t.amountPaise} > 0`,
    ),
  ],
);

export type WageSheetLineRow = typeof wageSheetLines.$inferSelect;

/**
 * Daily attendance of direct labour: one row per labourer per day, on one project.
 * `wage_sheet_id` is set while a (non-cancelled) wage sheet holds the row; such rows can
 * no longer be edited. `outside_geofence` flags a marking made away from the site.
 */
export const attendance = pgTable(
  'attendance',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    date: date('date').notNull(),
    status: text('status', { enum: ATTENDANCE_STATUSES }).notNull(),
    otHours: numeric('ot_hours', { precision: 4, scale: 1 }).notNull().default('0'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    outsideGeofence: boolean('outside_geofence').notNull().default(false),
    /** Pass 11, 4.2 (0128): saved at a fenced site with no position from the phone. */
    locationMissing: boolean('location_missing').notNull().default(false),
    markedBy: uuid('marked_by')
      .notNull()
      .references(() => users.id),
    markedAt: timestamp('marked_at', { withTimezone: true }).notNull().defaultNow(),
    wageSheetId: uuid('wage_sheet_id').references(() => wageSheets.id),
    /** The project task / BOQ activity the day's work was on (labour cost by task). */
    taskId: uuid('task_id').references(() => projectTasks.id),
  },
  (t) => [
    index('attendance_task_idx').on(t.taskId),
    unique('attendance_party_date_unique').on(t.partyId, t.date),
    check('attendance_status_check', sql`${t.status} in ('P', 'H', 'A')`),
    check('attendance_ot_check', sql`${t.otHours} >= 0 and (${t.status} <> 'A' or ${t.otHours} = 0)`),
    index('attendance_project_date_idx').on(t.projectId, t.date),
    index('attendance_wage_sheet_idx').on(t.wageSheetId),
  ],
);

/**
 * Pass 12, 3.4 (0146): half a day on each of two jobs. The attendance row stays on the first job
 * (made P, paid there once); this names the second job, where half that day's wage is costed.
 */
export const attendanceShares = pgTable(
  'attendance_shares',
  {
    attendanceId: uuid('attendance_id')
      .primaryKey()
      .references(() => attendance.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    taskId: uuid('task_id').references(() => projectTasks.id),
    markedBy: uuid('marked_by')
      .notNull()
      .references(() => users.id),
    markedAt: timestamp('marked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('attendance_shares_project_idx').on(t.projectId)],
);

export type AttendanceRow = typeof attendance.$inferSelect;

/**
 * Pass 9 review I-4 (migration 0092): the operator's request id for a new labourer added on site,
 * so a tap retried on a poor network returns the labourer already added instead of a second one.
 */
export const labourerRequests = pgTable(
  'labourer_requests',
  {
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    requestId: uuid('request_id').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'labourer_requests_pk', columns: [t.createdBy, t.requestId] }),
    check('labourer_requests_fingerprint_check', sql`${t.requestFingerprint} ~ '^[a-f0-9]{64}$'`),
  ],
);

/**
 * Pass 11, 3.6 (research L2): the answer to "ask your labour consultant about registration", once a
 * project's headcount reached `labour.headcount_watch`. One per project.
 */
export const headcountAnswers = pgTable(
  'headcount_answers',
  {
    projectId: uuid('project_id')
      .primaryKey()
      .references(() => projects.id),
    reachedOn: date('reached_on').notNull(),
    answer: text('answer').notNull(),
    answeredOn: date('answered_on').notNull(),
    answeredBy: uuid('answered_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('headcount_answers_answer_check', sql`length(btrim(${t.answer})) between 5 and 500`)],
);
