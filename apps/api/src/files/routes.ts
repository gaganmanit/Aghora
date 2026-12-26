import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import multipart, { type MultipartFile, type MultipartValue } from '@fastify/multipart';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { can, DOC_CREATE_PERMISSION, DOC_TYPES, ERROR_MESSAGES } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import {
  assertCanRead,
  docNotFound,
  getDocType,
  isRegisteredDocType,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { projectIdsOf, type AuthUser } from '../auth/guard.js';
import type { Tx } from '../db/client.js';
import { jvApprovals } from '../db/schema/jv.js';
import { users } from '../db/schema/identity.js';
import { attachments } from '../db/schema/files.js';
import { DomainError, conflict } from '../errors.js';
import { DiskStorage, detectFileType, newStorageKey, type Storage } from './storage.js';
import { nextRevision } from '../db/revision.js';

export const MAX_FILE_BYTES = 15 * 1024 * 1024;

const requestFields = z.object({
  docType: z.enum(DOC_TYPES), docId: z.string().uuid(), expectedOperatorId: z.string().uuid(),
});
const uploadFields = requestFields.partial({ expectedOperatorId: true }).extend({ requestId: z.string().uuid().optional() });

function checkOperator(actor: AuthUser, expected?: string) {
  if (expected && expected.toLowerCase() !== actor.id.toLowerCase())
    throw conflict('UPLOAD_OPERATOR_CHANGED');
}

// Attendance and repair writers lock the user before the source record. Use
// the same order for both file operations so assignment changes cannot deadlock.
function isSiteEvidence(type: typeof attachments.$inferSelect.docType) {
  // Pass 13, 1.4: a hire meter reading's photos are site evidence too.
  return type === 'attendance_day' || type === 'rectification' || type === 'hire_meter_log';
}

// Staff changes lock the same user row before replacing project assignments.
async function currentUploader(tx: Tx, actor: AuthUser) {
  const [user] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).for('share');
  if (!user?.active || user.role !== actor.role) throw new DomainError('FORBIDDEN', 403, 'Check access to this document.');
  return user.role === 'supervisor' ? { ...actor, projectIds: await projectIdsOf(tx, actor.id) } : actor;
}

async function uploadedFile(tx: Tx, type: typeof attachments.$inferSelect.docType, id: string, uploader: string, key: string) {
  const [saved] = await tx.select().from(attachments).where(and(
    eq(attachments.docType, type), eq(attachments.docId, id),
    eq(attachments.uploadedBy, uploader), eq(attachments.requestId, key),
  ));
  return saved;
}
const idParams = z.object({ id: z.string().uuid() });

const fileNotFound = () => new DomainError('FILE_NOT_FOUND', 404, 'File not found');

function fieldValue(fields: MultipartFile['fields'], name: string): unknown {
  const f = fields[name];
  const first = Array.isArray(f) ? f[0] : f;
  return first && first.type === 'field' ? (first as MultipartValue).value : undefined;
}

/** The client's file name without any path, control characters or excess length. */
function cleanFilename(name: string | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 200);
  return clean || 'file';
}

function contentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/[\\"]/g, '_');
  return `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function attachmentDto(row: typeof attachments.$inferSelect) {
  return {
    id: row.id,
    docType: row.docType,
    docId: row.docId,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    uploadedBy: row.uploadedBy,
    at: row.at,
  };
}

/**
 * Attachments: `POST /api/files` (multipart; fields docType and docId before the file;
 * jpeg/png/webp/pdf judged by content, at most 15 MB) attaches a file to a draft document
 * the caller can read and either created or may create (the type's create permission);
 * `GET /api/files/:id` serves it to anyone who can read the document.
 */
export async function fileRoutes(app: FastifyInstance, opts: { storage?: Storage }): Promise<void> {
  const storage = opts.storage ?? new DiskStorage(app.config.FILES_DIR);
  await app.register(multipart, { limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 10, fieldSize: 1000 } });

  app.post('/api/files', { preHandler: app.authenticate }, async (req, reply) => {
    const part = await req.file();
    if (!part) throw new DomainError('FILE_REQUIRED', 400, 'Attach a file');
    // The fields come before the file, so the document and the caller's rights are
    // checked before a single byte of the file is read.
    const fields = uploadFields.parse({
      docType: fieldValue(part.fields, 'docType'),
      docId: fieldValue(part.fields, 'docId'),
      requestId: fieldValue(part.fields, 'requestId'),
      expectedOperatorId: fieldValue(part.fields, 'expectedOperatorId'),
    });
    checkOperator(req.user, fields.expectedOperatorId);
    if (!isRegisteredDocType(fields.docType)) {
      throw new DomainError('UNKNOWN_DOC_TYPE', 400, `Documents of type ${fields.docType} do not take attachments yet`);
    }
    const def = getDocType(fields.docType);
    const assertMayAttach = (doc: WorkflowDoc | null, actor: AuthUser = req.user): WorkflowDoc => {
      if (!doc) throw docNotFound();
      assertCanRead(def, actor, doc);
      const siteEvidence = isSiteEvidence(fields.docType);
      if ((siteEvidence || doc.createdBy !== actor.id) && !can(actor.role, DOC_CREATE_PERMISSION[fields.docType])) {
        throw new DomainError('FORBIDDEN', 403, siteEvidence
          ? 'You no longer have permission to add evidence to this record.'
          : 'Only the creator or someone who can create these documents can attach files');
      }
      if (doc.status !== 'draft') {
        throw new DomainError('NOT_EDITABLE', 409, `A ${doc.status} document cannot take attachments`);
      }
      return doc;
    };
    assertMayAttach(await def.load(app.db, fields.docId));

    let bytes: Buffer;
    try {
      bytes = await part.toBuffer();
    } catch (err) {
      if (err instanceof app.multipartErrors.RequestFileTooLargeError) {
        throw new DomainError('FILE_TOO_LARGE', 413, 'Files can be at most 15 MB');
      }
      throw err;
    }
    const mime = detectFileType(bytes);
    const filename = cleanFilename(part.filename);
    const digest = fields.requestId ? createHash('sha256').update(bytes).digest('hex') : null;

    const created = await app.db.transaction(async (tx) => {
      // Locked and checked again so the document cannot be submitted while the file is being attached.
      const writer = isSiteEvidence(fields.docType) ? await currentUploader(tx, req.user) : null;
      const locked = await def.loadForUpdate(tx, fields.docId);
      const doc = assertMayAttach(locked, writer ?? await currentUploader(tx, req.user));
      if (fields.requestId) {
        const existing = await uploadedFile(tx, fields.docType, doc.id, req.user.id, fields.requestId);
        if (existing) {
          if (existing.filename !== filename || existing.requestSha256 !== digest) {
            throw conflict('UPLOAD_REQUEST_CHANGED');
          }
          return { row: existing, replayed: true };
        }
      }
      if (!mime) throw new DomainError('UNSUPPORTED_FILE', 415, 'Only JPEG, PNG, WebP and PDF files can be attached');
      const storageKey = newStorageKey();
      const [row] = await tx
        .insert(attachments)
        .values({
          docType: fields.docType,
          docId: doc.id,
          filename,
          requestId: fields.requestId ?? null,
          requestSha256: digest,
          mime,
          size: bytes.length,
          storageKey,
          uploadedBy: req.user.id,
        })
        .returning();
      const { requestId: _requestId, requestSha256: _requestSha256, ...auditRow } = row!;
      await writeAudit(tx, { ...auditContext(req), action: 'upload', entity: 'attachments', entityId: row!.id, after: auditRow });
      if (fields.docType === 'jv_approval') {
        await tx.update(jvApprovals).set({ updatedAt: nextRevision(jvApprovals.updatedAt) }).where(eq(jvApprovals.id, doc.id));
      }
      await storage.put(storageKey, Readable.from([bytes]));
      return { row: row!, replayed: false };
    });
    return reply.status(created.replayed ? 200 : 201).send(attachmentDto(created.row));
  });

  app.get('/api/files/requests/:requestId', { preHandler: app.authenticate }, async req => {
    const { requestId } = z.object({ requestId: z.string().uuid() }).parse(req.params);
    const { docType, docId, expectedOperatorId } = requestFields.strict().parse(req.query);
    checkOperator(req.user, expectedOperatorId);
    if (!isRegisteredDocType(docType)) throw docNotFound();
    const def = getDocType(docType);
    const visible = await def.load(app.db, docId);
    if (!visible) throw docNotFound();
    assertCanRead(def, req.user, visible);
    return app.db.transaction(async tx => {
      const writer = isSiteEvidence(docType) ? await currentUploader(tx, req.user) : null;
      const locked = await def.loadForUpdate(tx, docId);
      if (!locked) throw docNotFound();
      const actor = writer ?? await currentUploader(tx, req.user);
      assertCanRead(def, actor, locked);
      const row = await uploadedFile(tx, docType, locked.id, actor.id, requestId);
      return { attachment: row ? attachmentDto(row) : null };
    });
  });

  // Pass 9, 2.2: a photo or file of a lead can be taken off again by the office while the lead is
  // not lost. The stored bytes stay (the audit row names them); only the attachment goes.
  app.delete('/api/files/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    return app.db.transaction(async (tx) => {
      const [row] = await tx.select().from(attachments).where(eq(attachments.id, id)).for('update');
      if (!row || !isRegisteredDocType(row.docType)) throw fileNotFound();
      if (row.docType !== 'lead') throw new DomainError('FILE_NOT_REMOVABLE', 409, ERROR_MESSAGES.FILE_NOT_REMOVABLE);
      const def = getDocType(row.docType);
      const actor = await currentUploader(tx, req.user);
      const doc = await def.loadForUpdate(tx, row.docId);
      if (!doc) throw fileNotFound();
      assertCanRead(def, actor, doc);
      if (!can(actor.role, DOC_CREATE_PERMISSION[row.docType])) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
      if (doc.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${doc.status} document cannot take attachments`);
      await tx.delete(attachments).where(eq(attachments.id, id));
      const { requestId: _requestId, requestSha256: _requestSha256, ...auditRow } = row;
      await writeAudit(tx, { ...auditContext(req), action: 'delete', entity: 'attachments', entityId: id, before: auditRow });
      return { ok: true };
    });
  });

  app.get('/api/files/:id', { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const [row] = await app.db.select().from(attachments).where(eq(attachments.id, id));
    if (!row || !isRegisteredDocType(row.docType)) throw fileNotFound();
    const def = getDocType(row.docType);
    const doc = await def.load(app.db, row.docId);
    if (!doc) throw fileNotFound();
    assertCanRead(def, req.user, doc);
    const stream = await storage.get(row.storageKey);
    return reply
      .header('content-type', row.mime)
      .header('content-length', row.size)
      .header('content-disposition', contentDisposition(row.filename))
      .header('x-content-type-options', 'nosniff')
      .send(stream);
  });
}
