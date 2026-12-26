import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 3.5, 3.7 and 3.8: 0147 adds the trade tags and what a cash spend bought, and runs twice. */
it('0147 runs twice with its checks in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0147_trade_tags.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const names = (await db.execute<{ conname: string }>(sql.raw(`select conname from pg_constraint where conrelid in ('project_tasks'::regclass, 'stock_movements'::regclass, 'site_cash_entries'::regclass) order by conname`))).rows.map((r) => r.conname);
    expect(names).toEqual(expect.arrayContaining(['project_tasks_trade_check', 'stock_movements_trade_check', 'site_cash_entries_trade_check', 'site_cash_entries_item_check']));
    const cols = (await db.execute<{ c: string }>(sql.raw(`select table_name || '.' || column_name as c from information_schema.columns where (table_name, column_name) in (('project_tasks','trade'),('stock_movements','trade'),('site_cash_entries','trade'),('site_cash_entries','item_id'),('site_cash_entries','item_qty')) order by 1`))).rows.map((r) => r.c);
    expect(cols).toEqual(['project_tasks.trade', 'site_cash_entries.item_id', 'site_cash_entries.item_qty', 'site_cash_entries.trade', 'stock_movements.trade']);
  } finally {
    await drop();
  }
});
