import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { DmsDocumentCreate } from '@aghora/shared';
import type { AuthUser } from '../auth/guard.js';
import type { Tx } from '../db/client.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { DomainError } from '../errors.js';

export function assertDocumentOperator(user: AuthUser, expectedOperatorId?: string) {
  if (expectedOperatorId && expectedOperatorId.toLowerCase() !== user.id.toLowerCase()) {
    throw new DomainError('DOCUMENT_OPERATOR_CHANGED', 409, 'The signed-in user changed. Reopen the document upload before continuing.');
  }
}

export const documentRequestMissing = () => new DomainError('DOCUMENT_REQUEST_NOT_FOUND', 404, 'Document request not found');

/** Compare the initial intent, independently of today's editable metadata and current file. */
export function documentRequestFields(requestId: string | undefined, meta: DmsDocumentCreate, filename: string, bytes: Buffer, mime: string | null, actorId: string) {
  if (!requestId) return { requestId: null, requestFingerprint: null };
  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    actorId: actorId.toLowerCase(),
    meta: {
      title: meta.title, category: meta.category, projectId: meta.projectId?.toLowerCase() ?? null,
      partyId: meta.partyId?.toLowerCase() ?? null, folder: meta.folder ?? null, description: meta.description ?? null,
      tags: [...new Set(meta.tags)].sort(), expiryDate: meta.expiryDate ?? null, allowedRoles: [...new Set(meta.allowedRoles)].sort(),
    },
    filename, mime, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  })).digest('hex');
  return { requestId: requestId.toLowerCase(), requestFingerprint };
}

/** Creation and recovery use the same operator lock, followed by document then user locks. */
export async function findDocumentRequest(tx: Tx, requestId: string, actorId: string) {
  const key = actorId.toLowerCase() + ':' + requestId.toLowerCase();
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('dms_create_request'), hashtext(${key}))`);
  const [doc] = await tx.select().from(dmsDocuments).where(and(
    eq(dmsDocuments.createdBy, actorId), eq(dmsDocuments.requestId, requestId.toLowerCase()),
  )).for('share');
  return doc ?? null;
}

/** Only scoped creation/recovery responses echo the nonce. Never expose its fingerprint. */
export function publicDocument(doc: typeof dmsDocuments.$inferSelect, includeRequest = false) {
  const { requestId, requestFingerprint: _fingerprint, ...row } = doc;
  return { ...row, ...(includeRequest && requestId ? { requestId } : {}) };
}
