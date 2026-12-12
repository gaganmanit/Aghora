import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { desc, eq, getTableColumns } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema, QUOTE_TIERS, type SignedAgreementEvidence } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { bookings, constructionAgreements, quotations, signedConstructionAgreements as copies } from '../db/schema/sales.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { MAX_FILE_BYTES } from '../files/routes.js';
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
    tier: z.enum(QUOTE_TIERS),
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
export async function signedAgreementDetails(db: DbOrTx, bookingId: string, quotationId: string) {
  const { pdf: _pdf, bookingId: _id, ...metadata } = getTableColumns(copies);
  const [row] = await db.select(metadata).from(copies).where(eq(copies.bookingId, bookingId));
  const signedAgreement: SignedAgreementEvidence | null = row ? { ...row, recordedAt: row.recordedAt.toISOString() } : null;
  const agreementRevision = row?.agreementRevision ?? (await bookedRevision(db, quotationId))?.revision ?? 0;
  return { signedAgreement, agreementRevision };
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
    b.tier !== data.tier ||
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
    q.acceptedTier !== data.tier ||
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

export function registerSignedDownload(app: FastifyInstance) {
  app.get('/api/bookings/:id/signed-agreement', { preHandler: officeOnly(app) }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const [row] = await app.db
      .select({ pdf: copies.pdf, bytes: copies.bytes, sha256: copies.sha256 })
      .from(copies)
      .where(eq(copies.bookingId, id));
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
