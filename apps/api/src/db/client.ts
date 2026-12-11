import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export type Db = NodePgDatabase & { $client: pg.Pool };

export function createDb(url: string): Db {
  return drizzle(new pg.Pool({ connectionString: url }));
}

export async function closeDb(db: Db): Promise<void> {
  await db.$client.end();
}
