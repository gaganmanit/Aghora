import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 3.4: 0146 adds the half-day share of an attendance row, and runs twice. */
it('0146 runs twice with its keys in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0146_attendance_shares.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const fks = (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from pg_constraint where conrelid = 'attendance_shares'::regclass and contype = 'f'`))).rows[0]!.n;
    expect(fks).toBe(4);
    const pk = (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from pg_constraint where conrelid = 'attendance_shares'::regclass and contype = 'p'`))).rows[0]!.n;
    expect(pk).toBe(1);
    const idx = (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from pg_indexes where indexname = 'attendance_shares_project_idx'`))).rows[0]!.n;
    expect(idx).toBe(1);
    // The one-row-per-labourer-per-day rule stays.
    const unique = (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from pg_constraint where conname = 'attendance_party_date_unique'`))).rows[0]!.n;
    expect(unique).toBe(1);
  } finally {
    await drop();
  }
});
