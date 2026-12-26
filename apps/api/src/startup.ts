import { sql } from 'drizzle-orm';
import type { Db } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { seed, type SeedOptions } from './db/seed.js';

export interface StartupLog {
  info(msg: string): void;
  warn(msg: string): void;
}

const NO_USERS_WARNING = [
  '',
  '************************************************************************',
  '  NO USERS: nobody can sign in yet.',
  '  Create the first owner on the server with:',
  '    docker compose exec api npm run -s create-owner -- <phone> "<name>"',
  '  (or set SEED_OWNER_PHONE and SEED_OWNER_PASSWORD and restart the api).',
  '  For an owner who signs in through the urjaai SSO instead:',
  '    docker compose exec api npm run -s link-sso-owner -- --sso <username> --name "<name>"',
  '************************************************************************',
  '',
].join('\n');

/**
 * Runs on every API start, before listening: applies migrations, runs the idempotent seed
 * (chart of accounts, default settings, first owner from the options or SEED_OWNER_* env),
 * then warns loudly if the users table is still empty. The API keeps running either way.
 */
export async function prepareDatabase(
  db: Db,
  log: StartupLog,
  seedOpts: SeedOptions = {},
): Promise<{ ownerCreated: boolean; userCount: number }> {
  await runMigrations(db);
  log.info('Database migrations applied');
  const { ownerCreated } = await seed(db, { log, ...seedOpts });
  if (ownerCreated) log.info('First owner created from SEED_OWNER_PHONE');
  const result = await db.execute<{ n: number }>(sql`select count(*)::int as n from users`);
  const userCount = result.rows[0]!.n;
  if (userCount === 0) log.warn(NO_USERS_WARNING);
  return { ownerCreated, userCount };
}
