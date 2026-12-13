import { qtyToMilli, type StockTransferCreate } from '@aghora/shared';
import { ApiError } from '../../api';
import type { TransferDetail } from './types';
export type TransferInput = Omit<StockTransferCreate, 'requestId' | 'expectedOperatorId'>;
export type CheckedTransfer = TransferDetail & { updatedAt: string; requestId?: string; replayed?: boolean };
export interface TransferIntent { requestId: string; body: TransferInput; submit: boolean; createdId?: string; requiresAccessCheck?: boolean }
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const memory = new Map<string, TransferIntent>(), fallback = new Map<string, string>();
const slot = (actor: string) => 'aghora.stock-transfer.pending.' + actor;
const earlierSlot = (actor: string) => 'aghora.stock-transfer.unresolved.' + actor;
const memoryKey = (actor: string, nonce: string) => actor + ':' + nonce;
const recoveryError = () => new ApiError(503, 'TRANSFER_RECOVERY_STORAGE', 'The recovery reference could not be retained. Keep this page open and check it before continuing.');
export function readTransferRef(actor: string) {
  let value: string | null;
  try { value = sessionStorage.getItem(slot(actor)); } catch { return fallback.get(actor) ?? null; }
  if (value && !uuid.test(value)) throw recoveryError();
  return value ?? fallback.get(actor) ?? null;
}
export function transferIntent(actor: string, requestId: string | null) { return requestId ? memory.get(memoryKey(actor, requestId)) ?? null : null; }
export function rememberTransfer(actor: string, intent: TransferIntent) { memory.set(memoryKey(actor, intent.requestId), intent); }
export function markTransferAccessCheck(actor: string, requestId: string | null, required: boolean) {
  const current = transferIntent(actor, requestId);
  if (current) rememberTransfer(actor, { ...current, requiresAccessCheck: required });
}
export function retainTransfer(actor: string, intent: TransferIntent) {
  const previous = readTransferRef(actor);
  if (previous && previous !== intent.requestId) throw new ApiError(409, 'TRANSFER_RECOVERY_PENDING', 'Check the earlier transfer before starting another.');
  rememberTransfer(actor, intent); fallback.set(actor, intent.requestId);
  try {
    sessionStorage.setItem(slot(actor), intent.requestId);
    if (sessionStorage.getItem(slot(actor)) !== intent.requestId) throw recoveryError();
    fallback.delete(actor);
  } catch { throw recoveryError(); }
}
export function forgetTransfer(actor: string, requestId: string) {
  const previous = readTransferRef(actor);
  if (previous && previous !== requestId) throw new ApiError(409, 'TRANSFER_RECOVERY_PENDING', 'Another transfer is awaiting a check.');
  try { if (previous === requestId) sessionStorage.removeItem(slot(actor)); } catch { throw recoveryError(); }
  if (fallback.get(actor) === requestId) fallback.delete(actor);
  memory.delete(memoryKey(actor, requestId));
}
export function readEarlierTransfers(actor: string): string[] {
  try {
    const raw = sessionStorage.getItem(earlierSlot(actor));
    if (!raw) return [];
    const refs: unknown = JSON.parse(raw);
    if (!Array.isArray(refs) || !refs.every(ref => typeof ref === 'string' && uuid.test(ref))) throw recoveryError();
    return [...new Set(refs as string[])];
  } catch { throw recoveryError(); }
}
/** Only opaque references are archived. The unresolved earlier request is never forgotten. */
export function archiveTransfer(actor: string, requestId: string) {
  const refs = [...new Set([...readEarlierTransfers(actor), requestId])];
  try {
    sessionStorage.setItem(earlierSlot(actor), JSON.stringify(refs));
    if (sessionStorage.getItem(earlierSlot(actor)) !== JSON.stringify(refs)) throw recoveryError();
  } catch { throw recoveryError(); }
  forgetTransfer(actor, requestId); return refs;
}
export function assertTransferRecord(value: CheckedTransfer, actor: string, requestId?: string, id?: string) {
  if (!value || !uuid.test(value.id) || value.createdBy !== actor || requestId && value.requestId?.toLowerCase() !== requestId.toLowerCase() || id && value.id !== id
    || !uuid.test(value.fromProjectId) || !uuid.test(value.toProjectId) || value.fromProjectId === value.toProjectId || !Number.isFinite(Date.parse(value.updatedAt))
    || !['draft', 'submitted', 'verified', 'posted', 'cancelled'].includes(value.status) || !Array.isArray(value.lines) || !value.lines.length) {
    throw new ApiError(502, 'TRANSFER_RESPONSE_MISMATCH', 'The saved transfer could not be confirmed. Keep its reference and check again.');
  }
}
export function sameTransferContents(record: CheckedTransfer, body: TransferInput) {
  const normalize = (value: Pick<TransferInput, 'fromProjectId' | 'toProjectId' | 'transferDate' | 'vehicleNo' | 'note' | 'lines'>) => JSON.stringify({
    from: value.fromProjectId.toLowerCase(), to: value.toProjectId.toLowerCase(), date: value.transferDate,
    vehicle: value.vehicleNo?.trim().toUpperCase() || null, note: value.note?.trim() || null,
    lines: value.lines.map(row => ({ item: row.itemId.toLowerCase(), qty: qtyToMilli(row.qty).toString() })).sort((a, b) => a.item.localeCompare(b.item)),
  });
  try { return normalize(record) === normalize(body); } catch { return false; }
}
