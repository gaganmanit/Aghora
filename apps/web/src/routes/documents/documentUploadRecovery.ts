import { dmsDocumentCreateSchema, RECOVERY } from '@aghora/shared';
import { z } from 'zod';
import { ApiError } from '../../api';

const schema = z.object({
  version: z.literal(1), actorId: z.string().uuid(), requestId: z.string().uuid(), meta: dmsDocumentCreateSchema,
  file: z.object({ filename: z.string().min(1).max(500), mime: z.string().max(200), size: z.number().int().min(1).max(25 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
}).strict();
export type PendingDocumentUpload = z.infer<typeof schema>;
export interface DocumentUploadIdentity { id: string; createdBy: string; requestId: string }
const files = new Map<string, { requestId: string; file: File }>();
export const documentUploadKey = (actorId: string) => 'aghora.dms-upload.v1.' + actorId;
export function readDocumentUpload(actorId: string): PendingDocumentUpload | null {
  try {
    const raw = sessionStorage.getItem(documentUploadKey(actorId));
    if (!raw) return null;
    const pending = schema.parse(JSON.parse(raw));
    if (pending.actorId !== actorId) throw Error('Saved upload belongs to another login');
    return pending;
  } catch { throw new ApiError(503, 'DOCUMENT_RECOVERY_READ', 'We could not read the unsent upload on this phone or computer. Try again.'); }
}
export function rememberedDocumentFile(pending: PendingDocumentUpload | null) {
  if (!pending) return null;
  const memory = files.get(pending.actorId);
  return memory?.requestId === pending.requestId ? memory.file : null;
}
export function rememberDocumentFile(pending: PendingDocumentUpload, file: File) {
  files.set(pending.actorId, { requestId: pending.requestId, file });
}
export function storeDocumentUpload(pending: PendingDocumentUpload, file: File) {
  const value = JSON.stringify(schema.parse(pending));
  const existing = readDocumentUpload(pending.actorId);
  if (existing && JSON.stringify(existing) !== value) throw new ApiError(409, 'DOCUMENT_UPLOAD_PENDING', RECOVERY.earlierFirst('document upload'));
  try {
    sessionStorage.setItem(documentUploadKey(pending.actorId), value);
    if (sessionStorage.getItem(documentUploadKey(pending.actorId)) !== value) throw Error('Not retained');
  } catch { throw new ApiError(503, 'DOCUMENT_RECOVERY_WRITE', 'Could not keep this upload for recovery. Try again before uploading.'); }
  rememberDocumentFile(pending, file);
}
export function forgetDocumentUpload(pending: PendingDocumentUpload) {
  const stored = readDocumentUpload(pending.actorId);
  if (stored && stored.requestId !== pending.requestId) return;
  try { sessionStorage.removeItem(documentUploadKey(pending.actorId)); }
  catch { throw new ApiError(503, 'DOCUMENT_RECOVERY_CLEAR', 'The document is confirmed, but its saved recovery could not be cleared. Check it again.'); }
  if (files.get(pending.actorId)?.requestId === pending.requestId) files.delete(pending.actorId);
}
export async function documentFileIdentity(file: File): Promise<PendingDocumentUpload['file']> {
  if (!file.size || file.size > 25 * 1024 * 1024) throw new ApiError(422, 'DOCUMENT_FILE_SIZE', 'Choose a non-empty file up to 25 MB.');
  const buffer = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? Error('Could not read the selected file'));
    reader.onload = () => reader.result instanceof ArrayBuffer ? resolve(reader.result) : reject(Error('Could not read the selected file'));
    reader.readAsArrayBuffer(file);
  });
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(buffer).buffer);
  return { filename: file.name, mime: file.type, size: file.size, sha256: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') };
}
export function assertDocumentUploadIdentity(value: DocumentUploadIdentity, pending: PendingDocumentUpload) {
  if (!value || !z.string().uuid().safeParse(value.id).success || value.createdBy !== pending.actorId || value.requestId !== pending.requestId) {
    throw new ApiError(502, 'DOCUMENT_RESPONSE_MISMATCH', RECOVERY.unexpectedReply('document upload'));
  }
}
