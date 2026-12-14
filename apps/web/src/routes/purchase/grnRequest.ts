/** Only a random recovery reference is retained; delivery details and files stay in memory. */
export const grnRequestKey = (userId: string, poId: string) => `aghora.grn-request.${userId}.${poId}`;
const memory = new Map<string, { requestId: string; stored: boolean }>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function readGrnRequest(userId: string, poId: string) {
  const key = grnRequestKey(userId, poId);
  try {
    const requestId = sessionStorage.getItem(key);
    if (requestId && UUID.test(requestId)) { const entry = { requestId, stored: true }; memory.set(key, entry); return entry; }
    const fallback = memory.get(key);
    if (fallback && !fallback.stored) return fallback;
    memory.delete(key);
  } catch { return memory.get(key) ?? null; }
  return null;
}
export function keepGrnRequest(userId: string, poId: string, requestId: string): boolean {
  const key = grnRequestKey(userId, poId);
  memory.set(key, { requestId, stored: false });
  try { sessionStorage.setItem(key, requestId); memory.set(key, { requestId, stored: true }); return true; }
  catch { return false; }
}
export function forgetGrnRequest(userId: string, poId: string, requestId: string) {
  const key = grnRequestKey(userId, poId);
  if (memory.get(key)?.requestId === requestId) memory.delete(key);
  try { if (sessionStorage.getItem(key) === requestId) sessionStorage.removeItem(key); }
  catch { /* A late response must never remove a newer recovery reference. */ }
}
