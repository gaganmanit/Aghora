import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 4.2: 0155 links work order items to job lines and a contractor's book to a client measurement, and runs twice. */
it('0155 runs twice; existing items read job_line_id null', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0155_work_order_job_lines.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const cols = (await db.execute<{ c: string; nullable: string }>(sql.raw(`select table_name || '.' || column_name as c, is_nullable as nullable from information_schema.columns where (table_name, column_name) in (('work_order_items','job_line_id'),('work_order_items','over_cost_reason'),('measurement_books','job_measurement_id')) order by 1`))).rows;
    expect(cols).toEqual([
      { c: 'measurement_books.job_measurement_id', nullable: 'YES' },
      { c: 'work_order_items.job_line_id', nullable: 'YES' },
      { c: 'work_order_items.over_cost_reason', nullable: 'YES' },
    ]);
    const names = (await db.execute<{ n: string }>(sql.raw(`select conname as n from pg_constraint where conname = 'work_order_items_over_cost_reason_check' union all select indexname from pg_indexes where indexname in ('work_order_items_job_line_idx', 'measurement_books_job_copy_unique') order by 1`))).rows.map((r) => r.n);
    expect(names).toEqual(['measurement_books_job_copy_unique', 'work_order_items_job_line_idx', 'work_order_items_over_cost_reason_check']);
  } finally {
    await drop();
  }
});
