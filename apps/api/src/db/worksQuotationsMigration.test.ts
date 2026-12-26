import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 11, 2b.3: 0122 adds the quotation kind and the works lines, runs twice, and every old quotation reads turnkey. */
it('0122 runs twice; an old quotation reads as turnkey; the new rules are in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0122_works_quotations.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const col = async (table: string, column: string) =>
      (await db.execute<{ column_default: string | null; is_nullable: string }>(sql`select column_default, is_nullable from information_schema.columns where table_name = ${table} and column_name = ${column}`)).rows[0];
    // A quotation saved before 0122 gets the default: turnkey, with no works totals.
    expect(await col('quotations', 'kind')).toMatchObject({ column_default: "'turnkey'::text", is_nullable: 'NO' });
    expect(await col('quotations', 'works_total_paise')).toMatchObject({ column_default: null, is_nullable: 'YES' });
    expect(await col('quotation_extras', 'trade_rate_id')).toMatchObject({ is_nullable: 'YES' });
    expect(await col('signed_construction_agreements', 'tier')).toMatchObject({ is_nullable: 'YES' });
    const checks = (await db.execute<{ conname: string; def: string }>(sql`select conname, pg_get_constraintdef(oid) as def from pg_constraint where conname in ('quotations_kind_check','quotations_works_total_check','quotations_accepted_check','quotation_lines_trade_check','quotation_lines_unit_check','quotation_lines_values_check','quotation_extras_cost_rate_check') order by conname`)).rows;
    expect(checks.map((c) => c.conname)).toEqual(['quotation_extras_cost_rate_check', 'quotation_lines_trade_check', 'quotation_lines_unit_check', 'quotation_lines_values_check', 'quotations_accepted_check', 'quotations_kind_check', 'quotations_works_total_check']);
    // A turnkey quotation still needs its tier when accepted; a works one never has one.
    expect(checks.find((c) => c.conname === 'quotations_accepted_check')!.def).toMatch(/kind = 'works'.*accepted_tier IS NULL.*outcome = 'accepted'.*accepted_tier IS NOT NULL/s);
  } finally {
    await drop();
  }
});
