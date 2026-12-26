import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12 review I-2: 0158 adds the extra demands a signed works final account raised, and runs twice. */
it('0158 runs twice with its keys', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0158_works_final_account_extras.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const cols = (await db.execute<{ c: string }>(sql.raw(`select column_name as c from information_schema.columns where table_name = 'works_final_account_extras' order by ordinal_position`))).rows.map((r) => r.c);
    expect(cols).toEqual(['final_account_id', 'extra_id', 'sales_invoice_id']);
    const kinds = (await db.execute<{ t: string }>(sql.raw(`select contype::text as t from pg_constraint where conrelid = 'works_final_account_extras'::regclass order by 1`))).rows.map((r) => r.t);
    expect(kinds).toEqual(['f', 'f', 'f', 'p', 'u']);
  } finally {
    await drop();
  }
});
