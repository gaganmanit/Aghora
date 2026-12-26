import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 3.3: 0145 tags a works quotation and its booking with a land owner's unit, and runs twice. */
it('0145 runs twice with its checks in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0145_landowner_works.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const names = (await db.execute<{ conname: string }>(sql.raw(`select conname from pg_constraint where conrelid in ('quotations'::regclass, 'bookings'::regclass) order by conname`))).rows.map((r) => r.conname);
    expect(names).toEqual(expect.arrayContaining(['quotations_for_unit_check', 'bookings_for_unit_check']));
    const cols = (await db.execute<{ table_name: string }>(sql.raw(`select table_name from information_schema.columns where column_name = 'for_unit_id' and table_name in ('quotations','bookings') order by table_name`))).rows.map((r) => r.table_name);
    expect(cols).toEqual(['bookings', 'quotations']);
  } finally {
    await drop();
  }
});
