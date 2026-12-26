import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';

/**
 * Pass 13, 1.1 (research R1): a create sent from the phone's outbox carries a request id. The same
 * person, id and body is a resend and returns the first record; another body under the same id is
 * refused. As `site_cash_counts` (0107): an advisory lock on (person, id) for the transaction, then a
 * look-up by (created_by, request_id), then the insert with the fingerprint.
 */
export function requestFingerprint(userId: string, body: unknown): string {
  return createHash('sha256').update(JSON.stringify({ actorId: userId.toLowerCase(), body })).digest('hex');
}

/** Holds the (person, id) lock until the transaction ends, so two resends at once make one record. */
export async function lockRequest(tx: Tx, scope: string, userId: string, requestId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${scope}), hashtext(${`${userId.toLowerCase()}:${requestId}`}))`);
}
