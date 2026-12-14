import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';

/**
 * Deterministic lock waits for concurrency tests (code check 14 Dec 2026, I-4).
 *
 * The older tests polled pg_stat_activity for the waiting query's SQL text
 * (`query ilike '%users%for share%'`). That breaks when Drizzle changes the SQL it
 * generates, and the short deadlines failed on a busy CI runner. Instead:
 *
 *   1. hold the lock in the test's own transaction and note its backend with `backendPid(tx)`;
 *   2. start the request under test;
 *   3. `await waitForBlocked(db, { by: holder })`: some other backend in this database is
 *      waiting on a lock the holder owns (pg_blocking_pids), whatever SQL it runs.
 *
 * The holder only owns the locks the test took, so "blocked by the holder" proves the
 * request reached that lock. Use `count` to wait for several waiters.
 */
export async function backendPid(tx: Tx | Db): Promise<number> {
  const r = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
  return r.rows[0]!.pid;
}

/** Backends in this database that are waiting on a lock, optionally one held by `by`. */
export async function blockedCount(db: Db, by?: number | number[]): Promise<number> {
  const holders = by === undefined ? null : Array.isArray(by) ? by : [by];
  const r = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from pg_stat_activity a
    where a.datname = current_database() and a.pid <> pg_backend_pid()
      and cardinality(pg_blocking_pids(a.pid)) > 0
      and (${holders === null ? null : `{${holders.join(',')}}`}::int[] is null
           or pg_blocking_pids(a.pid) && ${holders === null ? null : `{${holders.join(',')}}`}::int[])`);
  return r.rows[0]!.n;
}

/**
 * Waits until at least `count` backends (default 1) are blocked, by `by` when given.
 * Throws after `timeoutMs` (default 10 s, generous for CI) with `what` in the message.
 */
export async function waitForBlocked(
  db: Db,
  opts: { by?: number | number[]; count?: number; timeoutMs?: number; what?: string } = {},
): Promise<void> {
  const { by, count = 1, timeoutMs = 10_000, what = 'the request' } = opts;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await blockedCount(db, by)) >= count) return;
    if (Date.now() > deadline) throw Error(`${what} did not wait on the held lock within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
