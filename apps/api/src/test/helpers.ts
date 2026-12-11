import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Config } from '../config.js';
import { closeDb, createDb, type Db } from '../db/client.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../db/migrations', import.meta.url));

function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  return url;
}

export async function createTestDb(): Promise<{ db: Db; url: string; drop(): Promise<void> }> {
  const name = `aghora_test_${randomBytes(6).toString('hex')}`;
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
  const db = createDb(url);

  // Tolerate an empty migrations folder (drizzle needs meta/_journal.json).
  if (existsSync(`${MIGRATIONS_DIR}/meta/_journal.json`)) {
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  }

  return {
    db,
    url,
    async drop() {
      await closeDb(db);
      const a = new pg.Client({ connectionString: adminUrl() });
      await a.connect();
      try {
        await a.query(`drop database if exists ${name} with (force)`);
      } finally {
        await a.end();
      }
    },
  };
}

export async function testApp(): Promise<{ app: FastifyInstance; db: Db; close(): Promise<void> }> {
  const t = await createTestDb();
  const config: Config = {
    DATABASE_URL: t.url,
    TEST_DATABASE_URL: adminUrl(),
    JWT_SECRET: 'test-secret-test-secret-test-secret-0000',
    FILES_DIR: './files-test',
    PORT: 3000,
  };
  const app = await buildApp({ db: t.db, config });
  await app.ready();
  return {
    app,
    db: t.db,
    async close() {
      await app.close();
      await t.drop();
    },
  };
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
