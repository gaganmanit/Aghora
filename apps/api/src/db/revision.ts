import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { z } from 'zod';

/**
 * Saved-version ("revision") helpers shared by every editor that checks the version a
 * screen opened. The revision is the row's `updated_at`.
 */

/**
 * The next revision of a row: now, but always at least one millisecond after the current
 * value, so two quick saves (or a server clock running behind the stored value) still give a
 * different revision.
 */
export function nextRevision(updatedAt: AnyColumn): SQL {
  return sql`greatest(clock_timestamp(), ${updatedAt} + interval '1 millisecond')`;
}

/**
 * True when the client sent the version it opened and the row has changed since. Compares
 * instants, so `...Z` and the same time with an offset are equal. No version sent (an older
 * tab) is never "changed": the caller keeps its earlier behaviour.
 */
export function revisionChanged(expected: string | undefined | null, current: Date): boolean {
  return expected != null && Date.parse(expected) !== current.getTime();
}

/**
 * The saved version a screen sends back in `If-Match`: an ISO instant in double quotes,
 * `"2026-12-14T10:00:00.000Z"` (an offset such as +05:30 is the same instant). Parses to the
 * unquoted instant; anything else is a 400.
 */
export const ifMatchRevision = z
  .string()
  .max(128)
  .regex(/^"[^"]+"$/, 'Send the saved version in double quotes.')
  .transform((value) => value.slice(1, -1))
  .pipe(z.string().datetime({ offset: true }));
