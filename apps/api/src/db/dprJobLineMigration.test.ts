import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 1.7: 0137 gives a daily report's work row the job line it is against, and runs twice. */
it('0137 runs twice with its column, foreign key and index', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0137_dpr_work_job_line.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const cols = (await db.execute<{ column_name: string; is_nullable: string }>(sql`select column_name, is_nullable from information_schema.columns where table_name = 'dpr_work' and column_name = 'job_line_id'`)).rows;
    expect(cols).toEqual([{ column_name: 'job_line_id', is_nullable: 'YES' }]);
    const fks = (await db.execute<{ conname: string }>(sql`select conname from pg_constraint where conrelid = 'dpr_work'::regclass and contype = 'f' and conname like '%job_line%'`)).rows;
    expect(fks.map((r) => r.conname)).toEqual(['dpr_work_job_line_id_job_lines_id_fk']);
    const idx = (await db.execute<{ indexname: string }>(sql`select indexname from pg_indexes where tablename = 'dpr_work'`)).rows.map((r) => r.indexname);
    expect(idx).toContain('dpr_work_job_line_idx');
  } finally {
    await drop();
  }
});
