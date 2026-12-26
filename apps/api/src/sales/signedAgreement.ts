import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, desc, eq, getTableColumns, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema, ERROR_MESSAGES, QUOTE_TIERS, type SignedAgreementEvidence, type WithdrawnSignedAgreement } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { bookings, constructionAgreements, quotations, signedAgreementWithdrawals as withdrawals, signedConstructionAgreements as copies } from '../db/schema/sales.js';
import { writeAudit } from '../audit/audit.js';
import { requireRole } from '../auth/guard.js';
import { actorAndAudit, type AuditInfo } from './common.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { MAX_FILE_BYTES } from '../files/routes.js';
import { undoEligibility } from './commissions.js';
import { logActivity } from './leads.js';
import { officeOnly } from './common.js';

const numeric = z
  .string()
  .regex(/^\d{1,14}$/)
  .transform(Number);
const signer = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const confirmation = z
  .object({
    clientSigner: signer,
    aghoraSigner: signer,
    clientSignedOn: dateSchema,
    aghoraSignedOn: dateSchema,
    clientConfirmed: z.literal('true'),
    aghoraConfirmed: z.literal('true'),
    quotationId: z.string().uuid(),
    quotationVersion: numeric,
    agreementRevision: numeric,
    /** Absent for a works booking (Pass 11, 2b.6). */
    tier: z.enum(QUOTE_TIERS).optional(),
    taxablePaise: numeric,
  })
  .strict();

const digest = (pdf: Buffer) => createHash('sha256').update(pdf).digest('hex');
const missing = () => new DomainError('FILE_REQUIRED', 400, 'Attach the PDF signed by the Client and Aghora');
export const signedCopyRequired = () =>
  new DomainError('SIGNED_COPY_REQUIRED', 422, 'Create a pre-booking, then record the copy signed by both parties from the booking page');

/** Screen for common upload mistakes and truncation. The approver reviews the actual signatures. */
function looksComplete(pdf: Buffer) {
  if (!/^%PDF-\d\.\d[\r\n]/.test(pdf.subarray(0, 16).toString('latin1'))) return false;
  // Both a traditional cross-reference table and a cross-reference stream are valid.
  const end = /startxref\s+(\d{1,10})\s+%%EOF\s*$/.exec(pdf.subarray(-4096).toString('latin1'));
  if (!end || !pdf.includes('endobj')) return false;
  const offset = Number(end[1]);
  if (offset <= 0 || offset >= pdf.length) return false;
  const reference = pdf.subarray(offset, offset + 256).toString('latin1');
  return /^xref\s/.test(reference) || /^\d+\s+\d+\s+obj\s*<</.test(reference);
}

/** Read the whole multipart envelope before locking any booking, including fields after the file. */
export async function readSignedCopy(app: FastifyInstance, req: FastifyRequest) {
  if (!req.isMultipart()) throw missing();
  const fields: Record<string, string> = Object.create(null);
  let pdf: Buffer | undefined;
  const invalid = () => new DomainError('VALIDATION', 400, 'Submit one signed PDF and one value for each field');
  try {
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (pdf || part.fieldname !== 'file') {
          part.file.resume();
          throw invalid();
        }
        pdf = await part.toBuffer();
        if (part.file.truncated || pdf.length > MAX_FILE_BYTES)
          throw new DomainError('FILE_TOO_LARGE', 413, 'The signed PDF must be at most 15 MB');
      } else {
        if (typeof part.value !== 'string' || part.valueTruncated || part.fieldnameTruncated || Object.hasOwn(fields, part.fieldname))
          throw invalid();
        fields[part.fieldname] = part.value;
      }
    }
  } catch (error) {
    if (error instanceof app.multipartErrors.RequestFileTooLargeError)
      throw new DomainError('FILE_TOO_LARGE', 413, 'The signed PDF must be at most 15 MB');
    if (error instanceof app.multipartErrors.FilesLimitError || error instanceof app.multipartErrors.FieldsLimitError) throw invalid();
    throw error;
  }
  if (!pdf?.length) throw missing();
  if (!looksComplete(pdf)) throw new DomainError('UNSUPPORTED_FILE', 415, 'Upload a complete, readable PDF of the signed agreement');
  const data = confirmation.parse(fields);
  const agreementDate = data.clientSignedOn > data.aghoraSignedOn ? data.clientSignedOn : data.aghoraSignedOn;
  if (agreementDate > todayIst()) throw new DomainError('BAD_DATE', 422, 'Neither signature can be dated in the future');
  return { data, agreementDate, pdf, sha256: digest(pdf) };
}

/** Revisions freeze when a booking is created. Never fetch the PDF bytes on a JSON detail request. */
async function bookedRevision(db: DbOrTx, quotationId: string) {
  const [row] = await db
    .select({
      revision: constructionAgreements.revision,
      taxablePaise: constructionAgreements.taxablePaise,
      createdAt: constructionAgreements.createdAt,
    })
    .from(constructionAgreements)
    .where(eq(constructionAgreements.quotationId, quotationId))
    .orderBy(desc(constructionAgreements.revision))
    .limit(1);
  return row;
}
const { pdf: _pdf, bookingId: _bookingId, ...copyMetadata } = getTableColumns(copies);
/** The booking's signed copy: the one without a withdrawal (code check 14 Dec, M-8). */
async function currentCopy(db: DbOrTx, bookingId: string) {
  const [row] = await db
    .select(copyMetadata)
    .from(copies)
    .leftJoin(withdrawals, eq(withdrawals.signedAgreementId, copies.id))
    .where(and(eq(copies.bookingId, bookingId), isNull(withdrawals.signedAgreementId)));
  return row;
}
async function withdrawnCopies(db: DbOrTx, bookingId: string): Promise<WithdrawnSignedAgreement[]> {
  const rows = await db
    .select({ ...copyMetadata, reason: withdrawals.reason, withdrawnBy: withdrawals.withdrawnBy, withdrawnByName: withdrawals.withdrawnByName, withdrawnAt: withdrawals.withdrawnAt })
    .from(copies)
    .innerJoin(withdrawals, eq(withdrawals.signedAgreementId, copies.id))
    .where(eq(copies.bookingId, bookingId))
    .orderBy(desc(withdrawals.withdrawnAt));
  return rows.map((r) => ({ ...r, recordedAt: r.recordedAt.toISOString(), withdrawnAt: r.withdrawnAt.toISOString() }));
}
export async function signedAgreementDetails(db: DbOrTx, bookingId: string, quotationId: string) {
  const row = await currentCopy(db, bookingId);
  const withdrawnSignedAgreements = await withdrawnCopies(db, bookingId);
  const signedAgreement: SignedAgreementEvidence | null = row ? { ...row, recordedAt: row.recordedAt.toISOString() } : null;
  const agreementRevision =
    row?.agreementRevision ?? withdrawnSignedAgreements[0]?.agreementRevision ?? (await bookedRevision(db, quotationId))?.revision ?? 0;
  return { signedAgreement, agreementRevision, withdrawnSignedAgreements };
}

const withdrawSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

/**
 * An owner withdraws a wrongly uploaded signed copy, with a reason. Nothing is changed or
 * deleted in the copies: the withdrawal is its own append-only row and an audit entry.
 * When no active copy remains, the execution is undone (Pass 7, 2.1): the booking waits for the
 * signed agreement again, an eligible commission goes back to accrued, and an approved one
 * cannot be paid until a copy is recorded. Paid commission is never reversed automatically.
 * Returns a notice when another copy keeps the booking executed.
 */
async function withdrawSignedCopy(tx: Tx, bookingId: string, actorId: string, reason: string, audit: AuditInfo): Promise<string | null> {
  const [b] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).for('update');
  if (!b) throw new DomainError('NOT_FOUND', 404, 'Booking not found');
  // The role can change while this waits for the booking: check it again under lock.
  const [actor] = await tx.select({ name: users.name, role: users.role, active: users.active }).from(users).where(eq(users.id, actorId)).for('share');
  if (!actor?.active || actor.role !== 'owner') throw new DomainError('FORBIDDEN', 403, 'Only an owner can withdraw a signed copy');
  const copy = await currentCopy(tx, bookingId);
  if (!copy) throw new DomainError('NO_SIGNED_COPY', 404, 'This booking has no signed copy to withdraw');
  await tx.insert(withdrawals).values({ signedAgreementId: copy.id, bookingId, reason, withdrawnBy: actorId, withdrawnByName: actor.name });
  const undo = b.stage === 'booked' && !(await currentCopy(tx, bookingId));
  const paid = undo ? await undoEligibility(tx, bookingId) : null;
  if (undo) {
    await tx.update(bookings).set({ stage: 'pre_booking', agreementDate: null, updatedAt: new Date() }).where(eq(bookings.id, bookingId));
    if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Signed copy withdrawn: ${b.bookingNo} waits for the signed agreement`, actorId, { type: 'booking', id: bookingId });
  }
  await writeAudit(tx, {
    actor: { id: actorId, role: 'owner' }, ...audit, action: 'withdraw_signed_copy', entity: 'bookings', entityId: bookingId,
    before: { signedAgreementId: copy.id, sha256: copy.sha256, bytes: copy.bytes, recordedAt: copy.recordedAt.toISOString(), stage: b.stage, agreementDate: b.agreementDate },
    after: { reason, ...(undo ? { stage: 'pre_booking', agreementDate: null } : {}), ...(paid ? { commissionPaidBeforeWithdrawal: true } : {}) },
  });
  return undo || b.stage !== 'booked' ? null : ERROR_MESSAGES.ANOTHER_SIGNED_COPY;
}

/** The caller holds the booking lock and has checked the approver's commercial authority. */
export async function retainSignedCopy(
  tx: Tx,
  b: typeof bookings.$inferSelect,
  actorId: string,
  input: Awaited<ReturnType<typeof readSignedCopy>>,
) {
  const { data, pdf, sha256 } = input;
  const mismatch = () =>
    new DomainError('AGREEMENT_CONFLICT', 409, 'The signed copy must match the approved quotation, package, revision and booking value');
  if (
    b.kind !== 'turnkey' ||
    !b.quotationId ||
    b.quotationId !== data.quotationId ||
    b.tier !== (data.tier ?? null) ||
    b.agreementValuePaise !== data.taxablePaise
  )
    throw mismatch();
  const [q] = await tx.select().from(quotations).where(eq(quotations.id, b.quotationId)).for('share');
  const revision = await bookedRevision(tx, b.quotationId);
  if (
    !q ||
    q.version !== data.quotationVersion ||
    q.status !== 'posted' ||
    q.outcome !== 'accepted' ||
    q.acceptedTier !== (data.tier ?? null) ||
    b.gstBps !== q.gstBps ||
    (revision?.revision ?? 0) !== data.agreementRevision ||
    (revision && revision.taxablePaise !== data.taxablePaise)
  )
    throw mismatch();
  const earliest = [q.quoteDate, q.outcomeAt && todayIst(q.outcomeAt), revision && todayIst(revision.createdAt)].reduce<string>(
    (date, value) => (value && value > date ? value : date),
    q.quoteDate,
  );
  if (data.clientSignedOn < earliest || data.aghoraSignedOn < earliest) {
    throw new DomainError('BAD_DATE', 422, 'The parties must sign after package acceptance and preparation of the selected revision');
  }
  const [verifier] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actorId));
  const { clientConfirmed, aghoraConfirmed, ...evidence } = data;
  try {
    await tx
      .insert(copies)
      .values({ ...evidence, bookingId: b.id, recordedBy: actorId, recorderName: verifier!.name, sha256, bytes: pdf.length, pdf });
  } catch (err) {
    if (isUniqueViolation(err, 'signed_construction_agreements_digest_unique')) {
      throw new DomainError('SIGNED_COPY_REUSED', 409, 'This signed PDF has already been recorded against a booking');
    }
    throw err;
  }
  return {
    sha256,
    bytes: pdf.length,
    quotationId: q.id,
    quotationVersion: q.version,
    agreementRevision: data.agreementRevision,
    clientConfirmed: clientConfirmed === 'true',
    aghoraConfirmed: aghoraConfirmed === 'true',
    clientSignedOn: data.clientSignedOn,
    aghoraSignedOn: data.aghoraSignedOn,
  };
}

export function registerSignedDownload(app: FastifyInstance, after: (id: string) => Promise<unknown>) {
  app.post('/api/bookings/:id/signed-agreement/withdraw', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { reason } = withdrawSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const notice = await app.db.transaction((tx) => withdrawSignedCopy(tx, id, req.user.id, reason, audit));
    const booking = await after(id);
    return notice ? { ...(booking as object), notice } : booking;
  });
  app.get('/api/bookings/:id/signed-agreement', { preHandler: officeOnly(app) }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const [row] = await app.db
      .select({ pdf: copies.pdf, bytes: copies.bytes, sha256: copies.sha256 })
      .from(copies)
      .leftJoin(withdrawals, eq(withdrawals.signedAgreementId, copies.id))
      .where(and(eq(copies.bookingId, id), isNull(withdrawals.signedAgreementId)));
    if (!row) throw new DomainError('FILE_NOT_FOUND', 404, 'No signed PDF is on file for this booking');
    if (row.pdf.length !== row.bytes || digest(row.pdf) !== row.sha256)
      throw new DomainError('SIGNED_COPY_DAMAGED', 500, 'The stored copy failed its integrity check');
    return reply
      .type('application/pdf')
      .header('Content-Disposition', 'attachment; filename="signed-construction-agreement.pdf"')
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Content-SHA256', row.sha256)
      .send(row.pdf);
  });
}
