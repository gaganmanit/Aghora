import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { ImportKind, ImportResult, ImportRowResult } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import type { Tx } from '../db/client.js';
import { importRuns } from '../db/schema/imports.js';
import { conflict } from '../errors.js';

/**
 * Pass 11, 1.6: the one way a list comes in. A list is checked first (the preview writes nothing),
 * then added in one transaction under the request id the screen holds. The same request id with
 * the same list answers what the first run answered (`replayed: true`) and adds nothing; the same
 * id with another list is refused with IMPORT_REQUEST_CHANGED. A list with row errors adds
 * nothing and stores nothing, so the corrected list can go again under the same id.
 */
export interface ImportRun {
  kind: ImportKind;
  scope: string | null;
  requestId: string;
  fingerprint: string;
  actor: Actor;
}

/** sha256 of what the person sent: the kind, where it goes, the list and the rows added anyway. */
export function importFingerprint(input: { kind: ImportKind; scope: string | null; csv: string; createAnyway?: number[] }): string {
  const createAnyway = [...(input.createAnyway ?? [])].sort((a, b) => a - b);
  return createHash('sha256').update(JSON.stringify({ kind: input.kind, scope: input.scope, csv: input.csv, createAnyway })).digest('hex');
}

/** Thrown by an import's work when rows have mistakes: nothing is added and no run is stored. */
export class ImportHasErrors extends Error {
  constructor(
    readonly rows: ImportRowResult[],
    readonly userMessage: string,
  ) {
    super(userMessage);
  }
}

/** The 422 a list with mistakes gets: every row, so the screen can list them by row number. */
export function sendImportErrors(reply: FastifyReply, err: ImportHasErrors) {
  return reply.status(422).send({ code: 'IMPORT_HAS_ERRORS', message: err.userMessage, details: { rows: err.rows } });
}

export async function runImport(tx: Tx, run: ImportRun, work: () => Promise<ImportResult>): Promise<ImportResult & { replayed?: true }> {
  const requestId = run.requestId.toLowerCase();
  // Review M-9: one request id of one person at a time, whatever the kind, so a second run under the
  // same id waits and then sees the first (409 IMPORT_REQUEST_CHANGED for another kind or list).
  // Taken before the kind's lock, always in this order.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`import-request:${run.actor.id}:${requestId}`}))`);
  // One list of a kind at a time: two at once must not both add the same row.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`import:${run.kind}`}))`);
  const [first] = await tx.select().from(importRuns).where(and(eq(importRuns.createdBy, run.actor.id), eq(importRuns.requestId, requestId)));
  if (first) {
    if (first.requestFingerprint !== run.fingerprint || first.kind !== run.kind) throw conflict('IMPORT_REQUEST_CHANGED');
    return { ...(first.result as ImportResult), replayed: true };
  }
  const result = await work();
  await tx.insert(importRuns).values({
    kind: run.kind,
    scope: run.scope,
    requestId,
    requestFingerprint: run.fingerprint,
    rowsTotal: result.rows.length,
    rowsAdded: result.added,
    rowsSkipped: result.skipped,
    result,
    createdBy: run.actor.id,
  });
  return result;
}
