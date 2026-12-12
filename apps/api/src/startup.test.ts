import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { users } from './db/schema/identity.js';
import { prepareDatabase } from './startup.js';
import { createTestDb } from './test/helpers.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A database with no tables at all, as on a fresh server. */
async function emptyDb() {
  const dir = mkdtempSync(join(tmpdir(), 'no-migrations-'));
  const t = await createTestDb({ migrationsFolder: dir });
  cleanups.push(async () => {
    await t.drop();
    rmSync(dir, { recursive: true, force: true });
  });
  return t.db;
}

function recorder() {
  const warnings: string[] = [];
  return { warnings, log: { info: () => {}, warn: (m: string) => warnings.push(m) } };
}

describe('prepareDatabase', () => {
  it('migrates and seeds an empty database, and warns loudly when there is no user', async () => {
    const db = await emptyDb();
    const { warnings, log } = recorder();
    const result = await prepareDatabase(db, log, {});
    expect(result).toEqual({ ownerCreated: false, userCount: 0 });
    const accounts = await db.execute(sql`select count(*)::int as n from accounts`);
    expect(accounts.rows[0]).toEqual({ n: expect.any(Number) });
    expect((accounts.rows[0] as { n: number }).n).toBeGreaterThan(10);
    expect(warnings.join('\n')).toMatch(/NO USERS/);
    expect(warnings.join('\n')).toMatch(/create-owner/);
  });

  it('creates the owner from the seed options and does not warn; a second start changes nothing', async () => {
    const db = await emptyDb();
    const { warnings, log } = recorder();
    const opts = { ownerPhone: '9800000001', ownerPassword: 'owner-pass-1' };
    expect(await prepareDatabase(db, log, opts)).toEqual({ ownerCreated: true, userCount: 1 });
    expect(await prepareDatabase(db, log, opts)).toEqual({ ownerCreated: false, userCount: 1 });
    expect(warnings).toEqual([]);
    const rows = await db.select().from(users);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phone: '9800000001', role: 'owner' });
  });
});
