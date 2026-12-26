import { and, asc, eq, sql } from 'drizzle-orm';
import { ADVANCE_TRIGGERS, ERROR_MESSAGES, qtyToMilli, type BillingMode, type WorksTrigger } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { bookingExtraLines, bookingExtras, bookings, bookingStages, jobMeasurementRows, jobMeasurements, worksFinalAccounts } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { stageBeforeErpSql } from '../sales/beforeErp.js';
import { siteEvidence, type EvidenceStage, type SiteDone } from '../sales/bookings.js';
import { isWorksBooking, jobLinesOf } from './jobLines.js';

/**
 * Pass 12, 2.1 (research B4, U9): a works booking's stages are done by the site's own records. A
 * stage's trigger says which: "on booking" (the booking date), "start of work" (the earliest of the
 * first attendance on the project, the first verified client measurement and the first daily report
 * sent in) or "all measured" (the day the measurement that brought the last job line to its agreed
 * quantity was taken). A stage with no trigger is matched by name, as `siteEvidence` does.
 */

export interface WorksStage extends EvidenceStage {
  worksTrigger?: WorksTrigger | null;
}

type Done = NonNullable<SiteDone>;

/** A stage with one of these triggers is an advance, demanded as a stage when the job is billed by measurement. */
export const isAdvanceStage = (s: { worksTrigger?: WorksTrigger | null }) => !!s.worksTrigger && ADVANCE_TRIGGERS.includes(s.worksTrigger);

/** The first day of work on the booking's site, and which record shows it; null before any. */
export async function firstDayOfWork(db: DbOrTx, bookingId: string, projectId: string): Promise<Done | null> {
  const rows = await db.execute<{ source: 'attendance' | 'measurement' | 'report'; date: string | null }>(sql`
    select 'attendance' as source, min(a.date)::text as date from attendance a where a.project_id = ${projectId} and a.status <> 'A'
    union all
    select 'measurement', min(m.measured_on)::text from job_measurements m where m.booking_id = ${bookingId} and m.status = 'posted'
    union all
    select 'report', min(r.report_date)::text from daily_reports r where r.project_id = ${projectId} and r.status not in ('draft', 'cancelled')`);
  let first: Done | null = null;
  for (const r of rows.rows) if (r.date && (!first || r.date < first.date)) first = { source: r.source, date: r.date };
  return first;
}

/**
 * The day every job line was measured (verified) to its agreed quantity: the date of the sheet that
 * brought the last line there. Null while any line is short, or the job has no lines.
 */
export async function allMeasuredOn(db: DbOrTx, bookingId: string): Promise<string | null> {
  const lines = await jobLinesOf(db, bookingId);
  if (lines.length === 0) return null;
  const rows = await db
    .select({ jobLineId: jobMeasurementRows.jobLineId, qty: jobMeasurementRows.qty, measuredOn: jobMeasurements.measuredOn })
    .from(jobMeasurementRows)
    .innerJoin(jobMeasurements, eq(jobMeasurements.id, jobMeasurementRows.measurementId))
    .where(and(eq(jobMeasurements.bookingId, bookingId), eq(jobMeasurements.status, 'posted')))
    .orderBy(asc(jobMeasurements.measuredOn), asc(jobMeasurements.verifiedAt), asc(jobMeasurementRows.rowNo));
  const agreed = new Map(lines.map((l) => [l.id, qtyToMilli(l.agreedQty)]));
  const sum = new Map<string, bigint>();
  const reached = new Map<string, string>();
  for (const r of rows) {
    const total = (sum.get(r.jobLineId) ?? 0n) + qtyToMilli(r.qty);
    sum.set(r.jobLineId, total);
    if (!reached.has(r.jobLineId) && total >= agreed.get(r.jobLineId)!) reached.set(r.jobLineId, r.measuredOn);
    // A later deduction can bring a line back below its quantity.
    if (reached.has(r.jobLineId) && total < agreed.get(r.jobLineId)!) reached.delete(r.jobLineId);
  }
  if (reached.size < lines.length) return null;
  return [...reached.values()].sort().at(-1)!;
}

/**
 * When the site recorded each stage of a works booking as done: by its trigger, or by name (as
 * `siteEvidence`) when it has none.
 */
export async function worksEvidence(db: DbOrTx, bookingId: string): Promise<(stage: WorksStage) => SiteDone> {
  const [b] = await db.select({ bookingDate: bookings.bookingDate, projectId: bookings.projectId }).from(bookings).where(eq(bookings.id, bookingId));
  if (!b) return () => null;
  const byName = await siteEvidence(db, b.projectId);
  const start = await firstDayOfWork(db, bookingId, b.projectId);
  const measured = await allMeasuredOn(db, bookingId);
  return (stage) => {
    switch (stage.worksTrigger) {
      case 'on_booking':
        return { source: 'booking', date: b.bookingDate };
      case 'start_of_work':
        return start;
      case 'all_measured':
        return measured ? { source: 'measurement', date: measured } : null;
      default:
        return byName(stage);
    }
  };
}

/** The evidence for any booking: by trigger for trade works, by milestone and inspection names otherwise. */
export async function evidenceFor(db: DbOrTx, b: { id: string; projectId: string }): Promise<(stage: WorksStage) => SiteDone> {
  return (await isWorksBooking(db, b.id)) ? worksEvidence(db, b.id) : siteEvidence(db, b.projectId);
}

/** The trigger a works stage gets at conversion, from its name: the works defaults "Start of work" and "On completion". */
export function triggerForStageName(name: string): WorksTrigger | null {
  const n = name.trim().toLowerCase().replace(/\s+/g, ' ');
  if (n === 'start of work') return 'start_of_work';
  if (n === 'on completion') return 'all_measured';
  return null;
}

// --- how the job is billed ----------------------------------------------------------------------

/** What holds the billing mode: `held` names it ("Running bill 1 is raised"), `message` says it in full. */
export interface ModeLock {
  held: string;
  message: string;
}

type LockCheck = (db: DbOrTx, bookingId: string, to: BillingMode) => Promise<string | null>;
const lockChecks: LockCheck[] = [];
/** 2.2 adds "a running bill is live" here, so this file does not read the bills it comes before. */
export function registerBillingModeLock(check: LockCheck): void {
  if (!lockChecks.includes(check)) lockChecks.push(check);
}

const cancellable = (held: string): ModeLock => ({ held, message: ERROR_MESSAGES.BILLING_MODE_LOCKED(held) });

/**
 * What stops the booking moving to `to`, or null. Either way: a signed works final account (review
 * M-2). To "measurement": a stage demanded before the ERP, advance or not (review C-1); a stage other
 * than an advance with a live demand; an extra by quantity with a live demand of its own (review
 * I-1). To "stages": a registered check (a live running bill).
 */
export async function billingModeLock(db: DbOrTx, bookingId: string, to: BillingMode): Promise<ModeLock | null> {
  const [fa] = await db.select({ status: worksFinalAccounts.status }).from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, bookingId));
  if (fa?.status === 'signed') return { held: 'The final account by trade is signed', message: ERROR_MESSAGES.BILLING_MODE_SIGNED };
  if (to === 'measurement') {
    const [before] = await db
      .select({ name: bookingStages.name })
      .from(bookingStages)
      .where(and(eq(bookingStages.bookingId, bookingId), stageBeforeErpSql(bookingStages.id)))
      .orderBy(asc(bookingStages.lineNo))
      .limit(1);
    if (before) return { held: `The ${before.name} stage was demanded before the ERP`, message: ERROR_MESSAGES.BILLING_MODE_BEFORE_ERP(before.name) };
    const demanded = await db
      .select({ name: bookingStages.name, worksTrigger: bookingStages.worksTrigger })
      .from(bookingStages)
      .innerJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
      .where(and(eq(bookingStages.bookingId, bookingId), sql`${salesInvoices.status} <> 'cancelled'`))
      .orderBy(asc(bookingStages.lineNo));
    const held = demanded.find((s) => !isAdvanceStage(s));
    if (held) return cancellable(`The ${held.name} stage is already demanded`);
    const [extra] = await db
      .select({ extraNo: bookingExtras.extraNo })
      .from(bookingExtras)
      .innerJoin(salesInvoices, eq(salesInvoices.id, bookingExtras.salesInvoiceId))
      .where(and(eq(bookingExtras.bookingId, bookingId), sql`${salesInvoices.status} <> 'cancelled'`, sql`exists (select 1 from ${bookingExtraLines} where ${bookingExtraLines.extraId} = ${bookingExtras.id})`))
      .orderBy(asc(bookingExtras.extraNo))
      .limit(1);
    if (extra) return cancellable(`Extra ${extra.extraNo} is already demanded`);
  }
  for (const check of lockChecks) {
    const held = await check(db, bookingId, to);
    if (held) return cancellable(held);
  }
  return null;
}

/** A works booking's billing: its mode (null in the column reads as stages) and whether it may change now. */
export async function billingOf(db: DbOrTx, b: { id: string; billingMode: BillingMode | null }) {
  const mode: BillingMode = b.billingMode ?? 'stages';
  const lock = await billingModeLock(db, b.id, mode === 'stages' ? 'measurement' : 'stages');
  const [fa] = await db.select({ status: worksFinalAccounts.status }).from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, b.id));
  return {
    mode,
    canChange: !lock,
    lockedBy: lock?.held ?? null,
    lockedMessage: lock?.message ?? null,
    /** Re-review N-1: the final account by trade is signed, so no stage or extra by quantity is demanded. */
    finalAccountSigned: fa?.status === 'signed',
  };
}

export const billingModeLocked = (lock: ModeLock) => new DomainError('BILLING_MODE_LOCKED', 409, lock.message);
export const billedByMeasurement = () => new DomainError('STAGE_BILLED_BY_MEASUREMENT', 409, ERROR_MESSAGES.STAGE_BILLED_BY_MEASUREMENT);
