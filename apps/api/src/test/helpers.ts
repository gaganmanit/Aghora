import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Config } from '../config.js';
import type { Mailer } from '../mail.js';
import { closeDb, createDb, type Db, type Tx } from '../db/client.js';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';

function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  return url;
}

function hasJournal(folder: string): boolean {
  return existsSync(`${folder}/meta/_journal.json`);
}

function hasSqlFiles(folder: string): boolean {
  return existsSync(folder) && readdirSync(folder).some((f) => f.endsWith('.sql'));
}

/**
 * Creates a throwaway database and migrates it. An empty migrations folder is
 * tolerated; .sql files without drizzle's journal (a broken checkout) or a failing
 * migration throw. On any setup failure the database is dropped before rethrowing.
 */
export async function createTestDb(
  opts: { migrationsFolder?: string; name?: string } = {},
): Promise<{ db: Db; url: string; drop(): Promise<void> }> {
  const migrationsFolder = opts.migrationsFolder ?? MIGRATIONS_DIR;
  const name = opts.name ?? `aghora_test_${randomBytes(6).toString('hex')}`;
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`invalid test database name: ${name}`);
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }

  const u = new URL(adminUrl());
  u.pathname = `/${name}`;
  const url = u.toString();
  // Room for tests that hold 20 transactions open at once (numbering race test).
  const db = createDb(url, { max: 25 });
  // `drop database ... with (force)` can reach a pooled connection that is still closing
  // after pool.end(); its "terminating connection" error must not surface as unhandled.
  db.$client.on('error', () => {});

  async function drop(): Promise<void> {
    await closeDb(db);
    const a = new pg.Client({ connectionString: adminUrl() });
    await a.connect();
    try {
      await a.query(`drop database if exists ${name} with (force)`);
    } finally {
      await a.end();
    }
  }

  try {
    if (hasJournal(migrationsFolder)) {
      await runMigrations(db, migrationsFolder);
    } else if (hasSqlFiles(migrationsFolder)) {
      throw new Error(
        `Migrations folder ${migrationsFolder} has .sql files but no meta/_journal.json`,
      );
    }
  } catch (err) {
    await drop();
    throw err;
  }

  return { db, url, drop };
}

export async function testApp(
  overrides: Partial<Config> = {},
  mailer?: Mailer,
): Promise<{ app: FastifyInstance; db: Db; close(): Promise<void> }> {
  const t = await createTestDb();
  const filesDir = mkdtempSync(join(tmpdir(), 'aghora-files-'));
  const config: Config = {
    DATABASE_URL: t.url,
    TEST_DATABASE_URL: adminUrl(),
    JWT_SECRET: 'test-secret-test-secret-test-secret-0000',
    FILES_DIR: filesDir,
    PORT: 3000,
    ...overrides,
  };
  let app: FastifyInstance;
  try {
    app = await buildApp({ db: t.db, config, mailer });
    await app.ready();
  } catch (err) {
    await t.drop();
    rmSync(filesDir, { recursive: true, force: true });
    throw err;
  }
  return {
    app,
    db: t.db,
    async close() {
      await app.close();
      await t.drop();
      rmSync(filesDir, { recursive: true, force: true });
    },
  };
}

export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
