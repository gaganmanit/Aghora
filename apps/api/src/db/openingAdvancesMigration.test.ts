import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 4.3: 0156 adds the opening advances applied to work orders, and runs twice. */
it('0156 runs twice with its check and indexes', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0156_work_order_opening_advances.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const cols = (await db.execute<{ c: string }>(sql.raw(`select column_name as c from information_schema.columns where table_name = 'work_order_opening_advances' order by ordinal_position`))).rows.map((r) => r.c);
    expect(cols).toEqual(['id', 'work_order_id', 'opening_row_id', 'amount_paise', 'recovery_bps', 'applied_by', 'applied_at']);
    const names = (await db.execute<{ n: string }>(sql.raw(`select conname as n from pg_constraint where conname = 'work_order_opening_advances_amount_check' union all select indexname from pg_indexes where tablename = 'work_order_opening_advances' and indexname like '%_idx' order by 1`))).rows.map((r) => r.n);
    expect(names).toEqual(['work_order_opening_advances_amount_check', 'work_order_opening_advances_order_idx', 'work_order_opening_advances_row_idx']);
  } finally {
    await drop();
  }
});
