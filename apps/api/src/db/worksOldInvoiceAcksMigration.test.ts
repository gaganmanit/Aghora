import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/**
 * Pass 13 T-1 and T-2: 0159 adds the owner's check of old invoices for a works booking, and the
 * credits a works final account's signature counted. It only adds, and it runs twice.
 */
it('0159 runs twice with its keys and columns', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0159_works_old_invoice_acks.sql'), 'utf8');
    expect(file).not.toMatch(/\b(drop|delete|update|truncate)\b/i);
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const cols = (await db.execute<{ c: string }>(sql.raw(`select column_name as c from information_schema.columns where table_name = 'works_old_invoice_acks' order by ordinal_position`))).rows.map((r) => r.c);
    expect(cols).toEqual(['id', 'booking_id', 'opening_row_id', 'doc_no', 'reason', 'request_id', 'acknowledged_by', 'acknowledged_at']);
    const kinds = (await db.execute<{ t: string }>(sql.raw(`select contype::text as t from pg_constraint where conrelid = 'works_old_invoice_acks'::regclass order by 1`))).rows.map((r) => r.t);
    expect(kinds).toEqual(['c', 'f', 'f', 'f', 'p', 'u']);
    const signed = (await db.execute<{ t: string; n: string }>(sql.raw(`select data_type as t, is_nullable as n from information_schema.columns where table_name = 'works_final_accounts' and column_name = 'signed_credit_ids'`))).rows;
    expect(signed).toEqual([{ t: 'ARRAY', n: 'YES' }]);
    const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ idx: number; when: number; tag: string }> };
    // Pass 13 Group 1 follows it (0160 on), so 0159 is found by its tag.
    expect(journal.entries.find((e) => e.tag === '0159_works_old_invoice_acks')).toMatchObject({ idx: 147, when: 1797311500000 });
  } finally {
    await drop();
  }
});
