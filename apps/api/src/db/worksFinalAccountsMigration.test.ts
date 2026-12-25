import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 2.4: 0141 adds the final account by trade, its lines and its credit notes, and runs twice. */
it('0141 runs twice with its checks in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0141_works_final_accounts.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const tables = `('works_final_accounts'::regclass, 'works_final_account_lines'::regclass, 'works_final_account_credit_notes'::regclass)`;
    const names = (await db.execute<{ conname: string }>(sql.raw(`select conname from pg_constraint where conrelid in ${tables} order by conname`))).rows.map((r) => r.conname);
    expect(names).toEqual(expect.arrayContaining(['works_final_accounts_status_check', 'works_final_accounts_signed_check', 'works_final_account_lines_qty_check']));
    const fks = (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from pg_constraint where conrelid in ${tables} and contype = 'f'`))).rows[0]!.n;
    expect(fks).toBe(8);
    const uniques = (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from pg_constraint where conrelid in ${tables} and contype = 'u'`))).rows[0]!.n;
    expect(uniques).toBe(2);
  } finally {
    await drop();
  }
});
