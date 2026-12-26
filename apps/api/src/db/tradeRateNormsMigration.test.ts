import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 3.6: 0148 adds the norms of a list line, and runs twice. */
it('0148 runs twice and keys a norm once per list line', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0148_trade_rate_norms.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const cols = (await db.execute<{ c: string }>(sql.raw(`select column_name as c from information_schema.columns where table_name = 'trade_rate_norms' order by ordinal_position`))).rows.map((r) => r.c);
    expect(cols).toEqual(['trade_rate_id', 'norm_id', 'created_by', 'created_at']);
    const pk = (await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from pg_constraint where conrelid = 'trade_rate_norms'::regclass and contype = 'p'`))).rows[0]!.n;
    expect(pk).toBe(1);
  } finally {
    await drop();
  }
});
