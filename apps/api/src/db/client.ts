import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export type Db = NodePgDatabase & { $client: pg.Pool };

/** A transaction handle as passed to `db.transaction(async (tx) => ...)`. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Anything that can run queries: the pool-backed db or an open transaction. */
export type DbOrTx = Db | Tx;

/** `max` is the pool size (node-postgres default 10). */
export function createDb(url: string, opts: { max?: number } = {}): Db {
  return drizzle(new pg.Pool({ connectionString: url, ...(opts.max ? { max: opts.max } : {}) }));
}

export async function closeDb(db: Db): Promise<void> {
  await db.$client.end();
}
