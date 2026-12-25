import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 4.4: 0157 adds the bills of a several-bill payment and its requests, and runs twice. */
it('0157 runs twice with its checks and index', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0157_voucher_payables.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const cols = async (t: string) => (await db.execute<{ c: string }>(sql.raw(`select column_name as c from information_schema.columns where table_name = '${t}' order by ordinal_position`))).rows.map((r) => r.c);
    expect(await cols('voucher_payables')).toEqual(['voucher_id', 'payable_kind', 'payable_id', 'amount_paise']);
    expect(await cols('party_payment_requests')).toEqual(['request_id', 'party_id', 'request_fingerprint', 'voucher_id', 'created_by', 'created_at']);
    const names = (await db.execute<{ n: string }>(sql.raw(`select conname as n from pg_constraint where conname in ('voucher_payables_kind_check', 'voucher_payables_amount_check', 'party_payment_requests_fingerprint_check') union all select indexname from pg_indexes where indexname = 'voucher_payables_payable_idx' order by 1`))).rows.map((r) => r.n);
    expect(names).toEqual(['party_payment_requests_fingerprint_check', 'voucher_payables_amount_check', 'voucher_payables_kind_check', 'voucher_payables_payable_idx']);
  } finally {
    await drop();
  }
});
