import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string; constraint?: string } };
    return `${err.cause?.constraint ?? ''} ${err.cause?.message ?? err.message}`;
  }
  return 'not refused';
}

/** Pass 11, 2b.1: 0121 makes trade_rates, widens the import kinds, runs twice and keeps its rules. */
it('0121 runs twice and keeps the trade rate rules', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0121_trade_rates.sql'), 'utf8');
    for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const add = (trade: string, description: string, unit = 'sqft', sell: number | null = 2800, cost: number | null = 1800) =>
      db.execute(sql`insert into trade_rates(trade, description, unit, sell_rate_paise, cost_rate_paise) values(${trade}, ${description}, ${unit}, ${sell}, ${cost})`);
    await add('painting', 'Plastic emulsion, 2 coats');
    expect(await refusal(add('painting', ' PLASTIC emulsion, 2 coats '))).toMatch(/trade_rates_line_unique/);
    await add('painting', 'Plastic emulsion, 2 coats', 'sqm');
    // No rates yet is allowed: the starter list comes without prices.
    await add('plaster', 'Internal plaster 12 mm', 'sqft', null, null);
    expect(await refusal(add('carpentry', 'Doors'))).toMatch(/trade_rates_trade_check/);
    expect(await refusal(add('painting', 'Enamel', 'litre'))).toMatch(/trade_rates_unit_check/);
    expect(await refusal(add('painting', 'Enamel', 'sqft', 0))).toMatch(/trade_rates_rates_check/);
    expect(await refusal(add('painting', 'x'))).toMatch(/trade_rates_description_check/);
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional importer','9800010121','unusable-fixture','accountant') returning id`)).rows[0]!.id;
    await db.execute(sql`insert into import_runs(kind,request_id,request_fingerprint,rows_total,rows_added,rows_skipped,result,created_by) values('trade_rates','00000000-0000-4000-8000-000000000121',${'b'.repeat(64)},1,1,0,'{}'::jsonb,${user})`);
    expect(await refusal(db.execute(sql`insert into import_runs(kind,request_id,request_fingerprint,rows_total,rows_added,rows_skipped,result,created_by) values('vouchers','00000000-0000-4000-8000-000000000122',${'b'.repeat(64)},1,1,0,'{}'::jsonb,${user})`))).toMatch(/import_runs_kind_check/);
  } finally {
    await drop();
  }
});
