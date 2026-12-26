import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users } from './schema/identity.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';
import type { Db } from './client.js';

/** Pass 11, 4.1: 0128 moves an Indian mobile to its ten digits, leaves clashes alone, and runs twice. */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0128_phone_and_attendance_location.sql'), 'utf8');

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

describe('migration 0128', () => {
  it('a +91 phone becomes ten digits, a clashing pair is left as it was, and it runs twice', async () => {
    const phones = ['+919800000001', '+919800000002', '09800000002', '919800000003', '+447700900123', '9800000004'];
    await db.insert(users).values(phones.map((phone, i) => ({ name: `User ${i}`, phone, role: 'supervisor' as const, passwordHash: 'x' })));
    await runMigration();
    await runMigration();
    const rows = await db.select({ name: users.name, phone: users.phone }).from(users).where(inArray(users.name, phones.map((_, i) => `User ${i}`)));
    const byName = Object.fromEntries(rows.map((r) => [r.name, r.phone]));
    expect(byName).toEqual({
      'User 0': '9800000001',
      'User 1': '+919800000002',
      'User 2': '09800000002',
      'User 3': '9800000003',
      'User 4': '+447700900123',
      'User 5': '9800000004',
    });
    const col = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from information_schema.columns where table_name = 'attendance' and column_name = 'location_missing'`,
    );
    expect(col.rows[0]!.n).toBe(1);
  });
});
