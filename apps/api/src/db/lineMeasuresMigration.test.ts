import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 1.2: 0135 adds the measurement rows of a quoted line, and runs twice. */
it('0135 runs twice and keeps a deduction negative', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0135_quotation_line_measures.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const checks = (await db.execute<{ conname: string; def: string }>(sql`select conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'quotation_line_measures'::regclass order by conname`)).rows;
    expect(checks.map((c) => c.conname)).toEqual(expect.arrayContaining(['quotation_line_measures_row_unique', 'quotation_line_measures_sign_check', 'quotation_line_measures_quotation_line_id_quotation_lines_id_fk']));
    expect(checks.find((c) => c.conname === 'quotation_line_measures_sign_check')!.def).toMatch(/deduction AND \(qty < /);
  } finally {
    await drop();
  }
});
