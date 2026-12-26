import { qtyToMilli, RECOVERY } from '@aghora/shared';
import { z } from 'zod';
import { ApiError } from '../../api';

const intentSchema = z.object({
  version: z.literal(1), actorId: z.string().uuid(), requestId: z.string().uuid(),
  projectId: z.string().uuid(), itemId: z.string().uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  qty: z.string().regex(/^\d{1,11}(\.\d{1,3})?$/).refine(qty => qtyToMilli(qty) > 0n), note: z.string().max(300).nullable(),
  projectCode: z.string().max(100), projectName: z.string().max(300), itemName: z.string().max(300), uom: z.string().max(20),
  /** The labour contractor given the material (Pass 7); absent on requests kept before it. */
  contractorId: z.string().uuid().nullable().optional(), contractorName: z.string().max(300).nullable().optional(),
  /** The contractor's work order the material is for (Pass 8, 3.1): chosen only when they have more than one. */
  workOrderId: z.string().uuid().nullable().optional(), workOrderNo: z.string().max(100).nullable().optional(),
}).strict();
export type StockIssueIntent = z.infer<typeof intentSchema>;
export interface StockIssueReceipt {
  id: string; createdBy: string; requestId: string; projectId: string; itemId: string; date: string; qty: string; note: string | null;
  contractorId?: string | null;
  workOrderId?: string | null;
}
export const stockIssueStorageKey = (actorId: string) => 'aghora.stock-issue.v1.' + actorId;

/** A single physical issue remains one request until the server confirms its result. */
export function readStockIssue(actorId: string): StockIssueIntent | null {
  try {
    const raw = sessionStorage.getItem(stockIssueStorageKey(actorId));
    if (!raw) return null;
    const intent = intentSchema.parse(JSON.parse(raw));
    if (intent.actorId !== actorId) throw Error('Saved stock issue belongs to another login');
    return intent;
  } catch {
    throw new ApiError(503, 'STOCK_ISSUE_RECOVERY_READ', 'We could not read the unsent stock issue on this phone or computer. Try again.');
  }
}
export function storeStockIssue(intent: StockIssueIntent) {
  const parsed = intentSchema.parse(intent);
  const value = JSON.stringify(parsed);
  const existing = readStockIssue(intent.actorId);
  if (existing && JSON.stringify(existing) !== value) {
    throw new ApiError(409, 'STOCK_ISSUE_PENDING', RECOVERY.earlierFirst('stock issue'));
  }
  try {
    sessionStorage.setItem(stockIssueStorageKey(intent.actorId), value);
    if (sessionStorage.getItem(stockIssueStorageKey(intent.actorId)) !== value) throw Error('Storage did not retain the request');
  } catch {
    throw new ApiError(503, 'STOCK_ISSUE_RECOVERY_WRITE', 'Could not keep this request for recovery. Try again before issuing stock.');
  }
}
export function forgetStockIssue(intent: StockIssueIntent) {
  const existing = readStockIssue(intent.actorId);
  if (existing && existing.requestId !== intent.requestId) return;
  try {
    sessionStorage.removeItem(stockIssueStorageKey(intent.actorId));
  } catch {
    throw new ApiError(503, 'STOCK_ISSUE_RECOVERY_CLEAR', 'The issue is confirmed, but its recovery could not be cleared. Check it again.');
  }
}
export function assertStockIssueReceipt(row: StockIssueReceipt, intent: StockIssueIntent) {
  let matches = false;
  try {
    matches = !!row && z.string().uuid().safeParse(row.id).success &&
      row.createdBy === intent.actorId && row.requestId === intent.requestId && row.projectId === intent.projectId &&
      row.itemId === intent.itemId && row.date === intent.date && row.note === intent.note &&
      (row.contractorId ?? null) === (intent.contractorId ?? null) &&
      // The server fills in a contractor's only order, so only a chosen order must come back as chosen.
      (!intent.workOrderId || row.workOrderId === intent.workOrderId) &&
      /^-\d{1,11}(\.\d{1,3})?$/.test(row.qty) && qtyToMilli(row.qty) === -qtyToMilli(intent.qty);
  } catch { /* A malformed receipt leaves the request unconfirmed. */ }
  if (!matches) throw new ApiError(502, 'STOCK_ISSUE_RESPONSE_MISMATCH', RECOVERY.unexpectedReply('stock issue'));
}
