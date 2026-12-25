import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 4.1: 0154 adds a contractor's trades and a rate card item's trade, and runs twice. */
it('0154 runs twice; an existing profile reads trade_keys {}', async () => {
  const { db, drop } = await createTestDb();
  try {
    const [party] = (await db.execute<{ id: string }>(sql.raw(`insert into parties (type, name) values ('contractor', 'Old Labour Co (fictional)') returning id`))).rows;
    await db.execute(sql.raw(`insert into contractor_profiles (party_id, model, trades) values ('${party!.id}', 'labour_only', 'Masonry, Plaster')`));
    const file = readFileSync(join(MIGRATIONS_DIR, '0154_contractor_trades.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const [p] = (await db.execute<{ trade_keys: string[]; trades: string }>(sql.raw(`select trade_keys, trades from contractor_profiles where party_id = '${party!.id}'`))).rows;
    expect(p).toEqual({ trade_keys: [], trades: 'Masonry, Plaster' });
    const names = (await db.execute<{ conname: string }>(sql.raw(`select conname from pg_constraint where conrelid in ('contractor_profiles'::regclass, 'rate_card_items'::regclass) order by conname`))).rows.map((r) => r.conname);
    expect(names).toEqual(expect.arrayContaining(['contractor_profiles_trade_keys_check', 'rate_card_items_trade_check']));
    await expect(db.execute(sql.raw(`update contractor_profiles set trade_keys = '{masonry}' where party_id = '${party!.id}'`))).rejects.toThrow();
    await db.execute(sql.raw(`update contractor_profiles set trade_keys = '{painting,plaster}' where party_id = '${party!.id}'`));
  } finally {
    await drop();
  }
});
