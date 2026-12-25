import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 2.2: 0140 adds the running and final bills of a works booking and their lines, and runs twice. */
it('0140 runs twice with its checks in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0140_works_bills.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const names = (await db.execute<{ conname: string }>(sql`select conname from pg_constraint where conrelid in ('works_bills'::regclass, 'works_bill_lines'::regclass) order by conname`)).rows.map((r) => r.conname);
    expect(names).toEqual(expect.arrayContaining([
      'works_bills_no_unique', 'works_bills_kind_check', 'works_bills_amounts_check', 'works_bills_unsigned_check', 'works_bills_request_check',
      'works_bill_lines_line_unique', 'works_bill_lines_values_check',
    ]));
    const idx = (await db.execute<{ indexname: string }>(sql`select indexname from pg_indexes where tablename in ('works_bills','works_bill_lines') order by indexname`)).rows.map((r) => r.indexname);
    expect(idx).toEqual(expect.arrayContaining(['works_bills_request_unique', 'works_bill_lines_job_line_idx']));
    const fks = (await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_constraint where conrelid in ('works_bills'::regclass, 'works_bill_lines'::regclass) and contype = 'f'`)).rows[0]!.n;
    expect(fks).toBe(5);
  } finally {
    await drop();
  }
});
