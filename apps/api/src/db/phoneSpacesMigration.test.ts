import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normaliseIndianMobile } from '@aghora/shared';
import { users } from './schema/identity.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';
import type { Db } from './client.js';

/**
 * Pass 11 re-review nit: 0128 left a phone saved with spaces (`+91 98000 00008`) as it was, so that
 * user signed in only by typing it as saved. 0133 takes out spaces, dashes and brackets and moves an
 * Indian mobile to its ten digits, as sign-in reads it, unless another user has (or would get) the
 * same ten digits. Names are fictional.
 */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0133_phone_spaces.sql'), 'utf8');

let t: Awaited<ReturnType<typeof createTestDb>>;
let db: Db;
async function runMigration() {
  await db.transaction(async (tx) => {
    for (const s of MIGRATION.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
  });
}

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
}, 90_000);
afterAll(async () => {
  await t?.drop();
});

describe('migration 0133', () => {
  it('a phone with spaces, dashes or brackets becomes ten digits, a clash is left as it was, and it runs twice', async () => {
    const phones = {
      'Spaced +91': '+91 98000 00008',
      Dashes: '98000-00011',
      'Dashes +91': '+91-98000-00012',
      Brackets: '(+91) 98000 00013',
      'Spaced 0': '098000 00014',
      'Clash spaced': '+91 98000 00015',
      'Clash ten digits': '9800000015',
      'Spaced foreign': '+44 7700 900123',
      'Ten digits': '9800000016',
      'Spaced toll-free': '1800 180 1551',
    };
    const names = Object.keys(phones);
    await db.insert(users).values(Object.entries(phones).map(([name, phone]) => ({ name, phone, role: 'supervisor' as const, passwordHash: 'x' })));
    await runMigration();
    await runMigration();
    const rows = await db.select({ name: users.name, phone: users.phone }).from(users).where(inArray(users.name, names));
    expect(Object.fromEntries(rows.map((r) => [r.name, r.phone]))).toEqual({
      'Spaced +91': '9800000008',
      Dashes: '9800000011',
      'Dashes +91': '9800000012',
      Brackets: '9800000013',
      'Spaced 0': '9800000014',
      'Clash spaced': '+91 98000 00015',
      'Clash ten digits': '9800000015',
      'Spaced foreign': '+44 7700 900123',
      'Ten digits': '9800000016',
      'Spaced toll-free': '1800 180 1551',
    });
    // Each phone it moved is what sign-in looks up for the number as it was saved.
    for (const name of ['Spaced +91', 'Dashes', 'Dashes +91', 'Brackets', 'Spaced 0']) {
      expect(rows.find((r) => r.name === name)!.phone).toBe(normaliseIndianMobile(phones[name as keyof typeof phones]));
    }
  });
});
