import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 3.1 and 3.2: 0144 adds an extra's lines and the plan-change papers, and runs twice. */
it('0144 runs twice with its checks in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0144_booking_extra_lines.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const names = (await db.execute<{ conname: string }>(sql.raw(`select conname from pg_constraint where conrelid in ('booking_extra_lines'::regclass, 'booking_extras'::regclass, 'job_lines'::regclass) order by conname`))).rows.map((r) => r.conname);
    expect(names).toEqual(expect.arrayContaining([
      'booking_extra_lines_line_unique', 'booking_extra_lines_trade_check', 'booking_extra_lines_unit_check', 'booking_extra_lines_sign_check',
      'job_lines_extra_line_fk', 'booking_extras_plan_change_check',
    ]));
    const fks = (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from pg_constraint where conrelid = 'booking_extra_lines'::regclass and contype = 'f'`))).rows[0]!.n;
    expect(fks).toBe(3);
    const cols = (await db.execute<{ column_name: string }>(sql.raw(`select column_name from information_schema.columns where table_name = 'booking_extras' and column_name in ('plan_change','consent_document_id','architect_note_document_id')`))).rows;
    expect(cols).toHaveLength(3);
  } finally {
    await drop();
  }
});
