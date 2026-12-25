import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, lt, lte, ne, sql } from 'drizzle-orm';
import {
  ERROR_MESSAGES,
  fyOf,
  JOB_MEASUREMENT_PREFIX,
  jobMeasurementCreateSchema,
  MEASURE_TYPE_OF_UNIT,
  measureDimensions,
  measuredQty,
  milliToQty,
  qtyToMilli,
  TRADE_UNIT_LABEL,
  trimQty,
  type JobLine,
  type JobMeasureRowInput,
  type JobMeasurementCreate,
  type JobMeasurementPatch,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import { nextRevision } from '../db/revision.js';
import { attachmentsOf, docNotFound, hasAttachment, historyOf, registerDocType, todayIst, type DocSummary, type WorkflowDoc } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { parties, projects, settings } from '../db/schema/masters.js';
import { bookings, jobLines, jobMeasurementRows, jobMeasurements, quotationLineMeasures } from '../db/schema/sales.js';
import { conflict, DomainError } from '../errors.js';
import { qtyOut } from '../procurement/common.js';
import type { AuditInfo } from '../sales/common.js';
import { bookingDocument } from '../sales/credits.js';
import { jobLinesOf, worksBooking } from './jobLines.js';

/**
 * Pass 12, 1.4: the client's measurement book against the job's lines, apart from the contractor's
 * book. A site supervisor (or the office) records a sheet with rows on the job's lines and a photo
 * and submits it; an owner or a manager who did not make it verifies it, which numbers it JM/{fy}/{seq}
 * and locks it. A verified sheet is never edited; the owner may cancel it while nothing billed
 * depends on it (Group 2 registers that check). No rate, amount or cost is read or returned here.
 */

export const DOC_TYPE = 'job_measurement';

// --- guards later groups register (2.2: a sheet on a running bill cannot be cancelled) ----------

export interface JobMeasurementGuard {
  beforeCancel(tx: Tx, measurementId: string): Promise<void>;
}
const guards: JobMeasurementGuard[] = [];
/** Adds a check run before the owner cancels a verified sheet; it throws a DomainError to refuse. */
export function registerJobMeasurementGuard(guard: JobMeasurementGuard): void {
  if (!guards.includes(guard)) guards.push(guard);
}

// --- reading -------------------------------------------------------------------------------------

const out = (v: string | null) => qtyOut(v);
const numberText = (qty: string) => Number(qty).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** Each job line's agreed, verified, waiting and over quantities, and the last day it was measured. */
export async function jobProgress(db: DbOrTx, bookingId: string, asOf?: string): Promise<Array<{ jobLineId: string; agreedQty: string; measuredQty: string; waitingQty: string; overQty: string; lastMeasuredOn: string | null }>> {
  const lines = await jobLinesOf(db, bookingId);
  const sums = await db
    .select({
      jobLineId: jobMeasurementRows.jobLineId,
      measured: sql<string>`coalesce(sum(${jobMeasurementRows.qty}) filter (where ${jobMeasurements.status} = 'posted'), 0)::numeric(14,3)::text`,
      waiting: sql<string>`coalesce(sum(${jobMeasurementRows.qty}) filter (where ${jobMeasurements.status} in ('draft','submitted','verified')), 0)::numeric(14,3)::text`,
      last: sql<string | null>`max(${jobMeasurements.measuredOn}) filter (where ${jobMeasurements.status} = 'posted')`,
    })
    .from(jobMeasurementRows)
    .innerJoin(jobMeasurements, eq(jobMeasurements.id, jobMeasurementRows.measurementId))
    .where(and(eq(jobMeasurements.bookingId, bookingId), asOf ? lte(jobMeasurements.measuredOn, asOf) : undefined))
    .groupBy(jobMeasurementRows.jobLineId);
  const by = new Map(sums.map((s) => [s.jobLineId, s]));
  return lines.map((l) => {
    const s = by.get(l.id);
    const measured = s ? qtyToMilli(s.measured) : 0n;
    const over = measured - qtyToMilli(l.agreedQty);
    return {
      jobLineId: l.id,
      agreedQty: l.agreedQty,
      measuredQty: milliToQty(measured),
      waitingQty: milliToQty(s ? qtyToMilli(s.waiting) : 0n),
      overQty: milliToQty(over > 0n ? over : 0n),
      lastMeasuredOn: s?.last ?? null,
    };
  });
}

/**
 * A sheet with its rows and, per job line it measures: the agreed quantity, verified before (other
 * verified sheets of the job), this sheet, to date, and whether to date runs past the agreed
 * quantity. Built from a field list with no money, for every role.
 */
export async function getJobMeasurement(db: DbOrTx, id: string) {
  const [h] = await db
    .select({
      id: jobMeasurements.id,
      docNo: jobMeasurements.docNo,
      bookingId: jobMeasurements.bookingId,
      bookingNo: bookings.bookingNo,
      projectId: jobMeasurements.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      siteAddress: projects.siteAddress,
      clientName: parties.name,
      measuredOn: jobMeasurements.measuredOn,
      note: jobMeasurements.note,
      status: jobMeasurements.status,
      verifiedAt: jobMeasurements.verifiedAt,
      signedDocumentId: jobMeasurements.signedDocumentId,
      signedDocumentTitle: dmsDocuments.title,
      signedBy: jobMeasurements.signedBy,
      signedAt: jobMeasurements.signedAt,
      createdBy: jobMeasurements.createdBy,
      createdAt: jobMeasurements.createdAt,
      updatedAt: jobMeasurements.updatedAt,
    })
    .from(jobMeasurements)
    .innerJoin(bookings, eq(bookings.id, jobMeasurements.bookingId))
    .innerJoin(projects, eq(projects.id, jobMeasurements.projectId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .leftJoin(dmsDocuments, eq(dmsDocuments.id, jobMeasurements.signedDocumentId))
    .where(eq(jobMeasurements.id, id));
  if (!h) throw docNotFound();
  const raw = await db
    .select({ r: jobMeasurementRows, lineNo: jobLines.lineNo })
    .from(jobMeasurementRows)
    .innerJoin(jobLines, eq(jobLines.id, jobMeasurementRows.jobLineId))
    .where(eq(jobMeasurementRows.measurementId, id))
    .orderBy(asc(jobMeasurementRows.rowNo));
  const rows = raw.map(({ r, lineNo }) => ({
    rowNo: r.rowNo, jobLineId: r.jobLineId, lineNo, place: r.place, nos: out(r.nos)!, length: out(r.length), breadth: out(r.breadth), height: out(r.height), qty: out(r.qty)!, deduction: r.deduction,
  }));
  const before = await db
    .select({ jobLineId: jobMeasurementRows.jobLineId, qty: sql<string>`sum(${jobMeasurementRows.qty})::numeric(14,3)::text` })
    .from(jobMeasurementRows)
    .innerJoin(jobMeasurements, eq(jobMeasurements.id, jobMeasurementRows.measurementId))
    // Before this sheet: every other verified sheet while it waits; once verified, those verified before it,
    // so a printed sheet's "to date" stays as it was when it was verified.
    .where(and(eq(jobMeasurements.bookingId, h.bookingId), eq(jobMeasurements.status, 'posted'), ne(jobMeasurements.id, id), h.verifiedAt ? lt(jobMeasurements.verifiedAt, h.verifiedAt) : undefined))
    .groupBy(jobMeasurementRows.jobLineId);
  const beforeBy = new Map(before.map((b) => [b.jobLineId, qtyToMilli(b.qty)]));
  const thisBy = new Map<string, bigint>();
  for (const r of rows) thisBy.set(r.jobLineId, (thisBy.get(r.jobLineId) ?? 0n) + qtyToMilli(r.qty));
  const lines = (await jobLinesOf(db, h.bookingId))
    .filter((l) => thisBy.has(l.id))
    .map((l) => {
      const prev = beforeBy.get(l.id) ?? 0n;
      const now = thisBy.get(l.id)!;
      return {
        jobLineId: l.id, lineNo: l.lineNo, trade: l.trade, description: l.description, unit: l.unit,
        agreedQty: l.agreedQty, previousQty: milliToQty(prev), thisQty: milliToQty(now), toDateQty: milliToQty(prev + now), over: prev + now > qtyToMilli(l.agreedQty),
      };
    });
  return { ...h, rows, lines, attachments: await attachmentsOf(db, DOC_TYPE, id), history: await historyOf(db, DOC_TYPE, id) };
}
export type JobMeasurementDetail = Awaited<ReturnType<typeof getJobMeasurement>>;

/** A job's sheets, newest first, with what each measured. No money. */
export async function listJobMeasurements(db: DbOrTx, bookingId: string) {
  return db
    .select({
      id: jobMeasurements.id,
      docNo: jobMeasurements.docNo,
      measuredOn: jobMeasurements.measuredOn,
      status: jobMeasurements.status,
      signed: sql<boolean>`${jobMeasurements.signedDocumentId} is not null`,
      createdBy: jobMeasurements.createdBy,
      createdAt: jobMeasurements.createdAt,
      rowCount: sql<number>`(select count(*)::int from ${jobMeasurementRows} r where r.measurement_id = "job_measurements"."id")`,
      summary: sql<string>`(select string_agg(s.d || ' ' || trim(trailing '.' from trim(trailing '0' from s.q::text)) || ' ' || s.u, ', ' order by s.n) from (select l.description d, l.unit u, l.line_no n, sum(r.qty) q from ${jobMeasurementRows} r join ${jobLines} l on l.id = r.job_line_id where r.measurement_id = "job_measurements"."id" group by l.id, l.description, l.unit, l.line_no) s)`,
    })
    .from(jobMeasurements)
    .where(eq(jobMeasurements.bookingId, bookingId))
    .orderBy(desc(jobMeasurements.measuredOn), desc(jobMeasurements.createdAt));
}

/**
 * 1.2 into 1.4: the quotation line's rows of each job line that has no verified sheet yet, as the
 * starting rows of the first measurement.
 */
export async function startRows(db: DbOrTx, bookingId: string) {
  const measured = db
    .select({ id: jobMeasurementRows.jobLineId })
    .from(jobMeasurementRows)
    .innerJoin(jobMeasurements, eq(jobMeasurements.id, jobMeasurementRows.measurementId))
    .where(and(eq(jobMeasurements.bookingId, bookingId), eq(jobMeasurements.status, 'posted')));
  const rows = await db
    .select({ jobLineId: jobLines.id, m: quotationLineMeasures })
    .from(jobLines)
    .innerJoin(quotationLineMeasures, eq(quotationLineMeasures.quotationLineId, jobLines.quotationLineId))
    .where(and(eq(jobLines.bookingId, bookingId), sql`${jobLines.id} not in (${measured})`))
    .orderBy(asc(jobLines.lineNo), asc(quotationLineMeasures.rowNo));
  return rows.map(({ jobLineId, m }) => ({ jobLineId, place: m.place, nos: out(m.nos)!, length: out(m.length), breadth: out(m.breadth), height: out(m.height), qty: out(m.qty)!, deduction: m.deduction }));
}

// --- writing -------------------------------------------------------------------------------------

/** The works booking a sheet is for: not cancelled, and on the user's sites. */
async function bookingToMeasure(db: DbOrTx, bookingId: string, user: Pick<AuthUser, 'role' | 'projectIds'>) {
  const b = await worksBooking(db, bookingId);
  assertProjectAccess(user as AuthUser, b.projectId);
  if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
  return b;
}

type PreparedRow = Omit<typeof jobMeasurementRows.$inferInsert, 'id' | 'measurementId'>;

/**
 * Each row's quantity from its dimensions by its line's unit (the contract book's rules): every row
 * on a line of this job (UNKNOWN_REFERENCE), the dimensions its type needs (MISSING_DIMENSION), no
 * row measuring to nothing (ZERO_MEASUREMENT), and no line coming to zero or less on the sheet.
 */
function prepareRows(lines: readonly JobLine[], rows: readonly JobMeasureRowInput[]): PreparedRow[] {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const net = new Map<string, bigint>();
  const prepared = rows.map((r, i): PreparedRow => {
    const line = byId.get(r.jobLineId);
    if (!line) throw new DomainError('UNKNOWN_REFERENCE', 422, `Row ${i + 1} is not on a line of this job`);
    const type = MEASURE_TYPE_OF_UNIT[line.unit];
    let qty: string;
    let dims: string[];
    try {
      dims = measureDimensions(type, r);
      qty = measuredQty(type, r);
    } catch (e) {
      throw new DomainError('MISSING_DIMENSION', 422, `Row ${i + 1} (${line.description}): ${(e as Error).message.toLowerCase()}`);
    }
    if (qtyToMilli(qty) === 0n) throw new DomainError('ZERO_MEASUREMENT', 422, `Row ${i + 1} measures to zero`);
    net.set(line.id, (net.get(line.id) ?? 0n) + qtyToMilli(qty));
    const needs = (d: string) => dims.includes(d);
    return {
      rowNo: i + 1, jobLineId: line.id, place: r.place ?? null, nos: type === 'direct' ? '1' : r.nos,
      length: needs('length') ? r.length ?? null : null, breadth: needs('breadth') ? r.breadth ?? null : null, height: needs('height') ? r.height ?? null : null,
      qty, deduction: r.deduction,
    };
  });
  for (const [lineId, total] of net) if (total <= 0n) throw new DomainError('LINE_ROWS_NOT_ABOVE_ZERO', 422, ERROR_MESSAGES.LINE_ROWS_NOT_ABOVE_ZERO(byId.get(lineId)!.lineNo));
  return prepared;
}

function assertDate(measuredOn: string) {
  if (measuredOn > todayIst()) throw new DomainError('DATE_IN_FUTURE', 422, ERROR_MESSAGES.DATE_IN_FUTURE);
}

/** The fingerprint of what a phone sent: the same request id with other details is a different sheet. */
export function jobMeasurementFingerprint(input: JobMeasurementCreate, actorId: string): string {
  const q = (v: string | null | undefined) => (v ? milliToQty(qtyToMilli(v)) : null);
  return createHash('sha256').update(JSON.stringify({
    actorId: actorId.toLowerCase(), bookingId: input.bookingId.toLowerCase(), measuredOn: input.measuredOn, note: input.note?.trim() || null,
    rows: input.rows.map((r) => ({ jobLineId: r.jobLineId.toLowerCase(), place: r.place?.trim() || null, nos: q(r.nos), length: q(r.length), breadth: q(r.breadth), height: q(r.height), qty: q(r.qty), deduction: r.deduction })),
  })).digest('hex');
}

const snapshot = ({ attachments: _a, history: _h, ...rest }: JobMeasurementDetail) => rest;

/**
 * Records a draft sheet. A retry with the same request id returns the first sheet (`replayed`); the
 * same id with other details is 409 JOB_MEASUREMENT_REQUEST_CHANGED.
 */
export async function createJobMeasurement(tx: Tx, input: JobMeasurementCreate, user: AuthUser, audit: AuditInfo = {}): Promise<{ sheet: JobMeasurementDetail; replayed: boolean }> {
  const requestId = input.requestId.toLowerCase();
  const fingerprint = jobMeasurementFingerprint(input, user.id);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('job_measurement_request'), hashtext(${`${user.id.toLowerCase()}:${requestId}`}))`);
  const [saved] = await tx.select({ id: jobMeasurements.id, fingerprint: jobMeasurements.requestFingerprint }).from(jobMeasurements).where(and(eq(jobMeasurements.createdBy, user.id), eq(jobMeasurements.requestId, requestId)));
  if (saved) {
    if (saved.fingerprint !== fingerprint) throw conflict('JOB_MEASUREMENT_REQUEST_CHANGED');
    const sheet = await getJobMeasurement(tx, saved.id);
    assertProjectAccess(user, sheet.projectId);
    return { sheet, replayed: true };
  }
  const b = await bookingToMeasure(tx, input.bookingId, user);
  assertDate(input.measuredOn);
  const rows = prepareRows(await jobLinesOf(tx, b.id), input.rows);
  const [row] = await tx
    .insert(jobMeasurements)
    .values({ bookingId: b.id, projectId: b.projectId, measuredOn: input.measuredOn, note: input.note ?? null, requestId, requestFingerprint: fingerprint, createdBy: user.id })
    .returning({ id: jobMeasurements.id });
  await tx.insert(jobMeasurementRows).values(rows.map((r) => ({ ...r, measurementId: row!.id })));
  const sheet = await getJobMeasurement(tx, row!.id);
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'create', entity: 'job_measurements', entityId: row!.id, after: snapshot(sheet) });
  return { sheet, replayed: false };
}

function asInput(m: JobMeasurementDetail, unitOf: Map<string, string>) {
  return {
    measuredOn: m.measuredOn,
    note: m.note,
    rows: m.rows.map((r) => {
      const direct = MEASURE_TYPE_OF_UNIT[unitOf.get(r.jobLineId) as keyof typeof MEASURE_TYPE_OF_UNIT] === 'direct';
      return { jobLineId: r.jobLineId, place: r.place, nos: r.nos, length: r.length, breadth: r.breadth, height: r.height, qty: direct ? trimQty(r.qty.replace('-', '')) : null, deduction: r.deduction };
    }),
  };
}

/** Edits a draft sheet (its maker only); `rows` replaces all rows. */
export async function updateJobMeasurement(tx: Tx, id: string, patch: JobMeasurementPatch, user: AuthUser, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(jobMeasurements).where(eq(jobMeasurements.id, id)).for('update');
  if (!locked) throw docNotFound();
  assertProjectAccess(user, locked.projectId);
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} measurement cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the person who recorded it can edit a draft measurement');
  const before = await getJobMeasurement(tx, id);
  const lines = await jobLinesOf(tx, locked.bookingId);
  const merged = jobMeasurementCreateSchema.omit({ bookingId: true, requestId: true }).parse({ ...asInput(before, new Map(lines.map((l) => [l.id, l.unit]))), ...patch });
  await bookingToMeasure(tx, locked.bookingId, user);
  assertDate(merged.measuredOn);
  const rows = prepareRows(lines, merged.rows);
  await tx.update(jobMeasurements).set({ measuredOn: merged.measuredOn, note: merged.note ?? null, updatedAt: nextRevision(jobMeasurements.updatedAt) }).where(eq(jobMeasurements.id, id));
  await tx.delete(jobMeasurementRows).where(eq(jobMeasurementRows.measurementId, id));
  await tx.insert(jobMeasurementRows).values(rows.map((r) => ({ ...r, measurementId: id })));
  const after = await getJobMeasurement(tx, id);
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'update', entity: 'job_measurements', entityId: id, before: snapshot(before), after: snapshot(after) });
  return after;
}

/** "Interior paint: 1,520 of 1,450 sq ft" for each line a sheet takes past its agreed quantity. */
export function overQuoted(m: JobMeasurementDetail): string[] {
  return m.lines.filter((l) => l.over).map((l) => `${l.description}: ${numberText(l.toDateQty)} of ${numberText(l.agreedQty)} ${TRADE_UNIT_LABEL[l.unit]}`);
}

// --- workflow ------------------------------------------------------------------------------------

type JmDoc = WorkflowDoc & { bookingId: string; measuredOn: string };

const docColumns = {
  id: jobMeasurements.id,
  status: jobMeasurements.status,
  date: jobMeasurements.measuredOn,
  measuredOn: jobMeasurements.measuredOn,
  projectId: jobMeasurements.projectId,
  createdBy: jobMeasurements.createdBy,
  bookingId: jobMeasurements.bookingId,
};

registerDocType<JmDoc>(DOC_TYPE, {
  table: jobMeasurements as never,
  postsToLedger: false,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(jobMeasurements).where(eq(jobMeasurements.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(jobMeasurements).where(eq(jobMeasurements.id, id)).for('update');
    return r ? { ...r, journalEntryId: null } : null;
  },
  /** The booking must still stand, and the sheet needs at least one site photo (PHOTO_REQUIRED). */
  async beforeSubmit(tx, doc) {
    const [b] = await tx.select({ stage: bookings.stage }).from(bookings).where(eq(bookings.id, doc.bookingId));
    if (!b || b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
    if (!(await hasAttachment(tx, DOC_TYPE, doc.id))) throw new DomainError('PHOTO_REQUIRED', 422, 'Add at least one site photo of the measured work before submitting');
  },
  /** A sheet that takes a line past its agreed quantity needs the verifier's reason (JOB_MEASURE_OVER_QUOTED), audited. */
  async beforeApprove(tx, doc, comment, actor) {
    const over = overQuoted(await getJobMeasurement(tx, doc.id));
    if (over.length === 0) return;
    if (!comment) throw new DomainError('JOB_MEASURE_OVER_QUOTED', 422, ERROR_MESSAGES.JOB_MEASURE_OVER_QUOTED(over.join('; ')));
    await writeAudit(tx, { actor, action: 'verify_excess', entity: 'job_measurements', entityId: doc.id, after: { comment, over } });
  },
  /** Verify and lock: the next JM number of the sheet's financial year. No journal. */
  async post(tx, doc) {
    const entryNo = await nextNumber(tx, JOB_MEASUREMENT_PREFIX, fyOf(doc.measuredOn));
    await tx.update(jobMeasurements).set({ verifiedAt: new Date() }).where(eq(jobMeasurements.id, doc.id));
    return { entryNo, entryId: null };
  },
  /** Only the owner cancels a verified sheet, and only while no registered check (2.2: a running bill) refuses. */
  async cancel(tx, doc, actor) {
    if (actor.role !== 'owner') throw new DomainError('FORBIDDEN', 403, 'Only the owner can cancel a verified measurement');
    for (const g of guards) await g.beforeCancel(tx, doc.id);
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: jobMeasurements.id,
        status: jobMeasurements.status,
        date: jobMeasurements.measuredOn,
        amountPaise: sql<number>`0::float8`,
        narration: sql<string>`${parties.name} || ' measurement, ' || ${bookings.bookingNo}`,
        projectId: jobMeasurements.projectId,
        createdBy: jobMeasurements.createdBy,
        createdAt: jobMeasurements.createdAt,
      })
      .from(jobMeasurements)
      .innerJoin(bookings, eq(bookings.id, jobMeasurements.bookingId))
      .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
      .where(inArray(jobMeasurements.status, statuses));
  },
});

// --- 1.5: the client's signed copy ---------------------------------------------------------------

/**
 * Files the client's signed sheet (a document in Documents, on the client or the job's site) against
 * a verified sheet. A second copy replaces the first; the audit keeps both.
 */
export async function fileSignedCopy(tx: Tx, id: string, documentId: string, user: AuthUser, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(jobMeasurements).where(eq(jobMeasurements.id, id)).for('update');
  if (!locked) throw docNotFound();
  assertProjectAccess(user, locked.projectId);
  if (locked.status !== 'posted') throw new DomainError('NOT_VERIFIED', 409, ERROR_MESSAGES.NOT_VERIFIED);
  const b = await worksBooking(tx, locked.bookingId);
  if (!(await bookingDocument(tx, documentId, b))) throw new DomainError('SIGNED_COPY_NOT_FILED', 422, ERROR_MESSAGES.SIGNED_COPY_NOT_FILED);
  await tx
    .update(jobMeasurements)
    .set({ signedDocumentId: documentId, signedBy: user.id, signedAt: sql`now()`, updatedAt: nextRevision(jobMeasurements.updatedAt) })
    .where(eq(jobMeasurements.id, id));
  await writeAudit(tx, {
    actor: { id: user.id, role: user.role },
    ...audit,
    action: 'signed_copy',
    entity: 'job_measurements',
    entityId: id,
    before: { signedDocumentId: locked.signedDocumentId, signedBy: locked.signedBy, signedAt: locked.signedAt },
    after: { signedDocumentId: documentId, signedBy: user.id },
  });
  return getJobMeasurement(tx, id);
}

/** The firm's name, address and GSTIN for the printed sheet, as the quotation's footer has them. */
export async function sheetCompany(db: DbOrTx) {
  const rows = await db.select({ key: settings.key, value: settings.value }).from(settings).where(inArray(settings.key, ['company.name', 'company.address', 'company.gstin']));
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    companyName: (map.get('company.name') as string | undefined) ?? 'Aghora Buildcon',
    companyAddress: (map.get('company.address') as string | undefined) ?? '',
    companyGstin: (map.get('company.gstin') as string | null | undefined) ?? null,
  };
}
