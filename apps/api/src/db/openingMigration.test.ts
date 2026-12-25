import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** The database's own reason (drizzle wraps it as the cause). */
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string; constraint?: string } };
    return `${err.cause?.constraint ?? ''} ${err.cause?.message ?? err.message}`;
  }
  return 'not refused';
}

/** Pass 11, 1.1: 0113 makes the opening tables, runs twice without harm, and keeps its rules. */
it('0113 runs twice and keeps the opening rules', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0113_opening_balances.sql'), 'utf8');
    for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional maker','9800010113','unusable-fixture','accountant') returning id`)).rows[0]!.id;
    const opening = (await db.execute<{ id: string }>(sql`insert into opening_balances(as_of,created_by) values('2026-12-01',${user}) returning id`)).rows[0]!.id;
    expect(await refusal(db.execute(sql`update opening_balances set status='posted' where id=${opening}`))).toMatch(/opening_balances_posted_check/);
    expect(await refusal(db.execute(sql`update opening_balances set request_id=gen_random_uuid(), request_fingerprint='x' where id=${opening}`))).toMatch(/opening_balances_request_check/);
    const row = (section: string, line: number, debit: number, credit: number) =>
      db.execute(sql`insert into opening_balance_rows(opening_id,section,line_no,debit_paise,credit_paise) values(${opening},${section},${line},${debit},${credit})`);
    await row('cash_bank', 1, 100, 0);
    // A stage fully paid before the ERP posts nothing.
    await row('client_stages', 4001, 0, 0);
    expect(await refusal(row('cash_bank', 1, 100, 0))).toMatch(/opening_balance_rows_line_unique/);
    expect(await refusal(row('cash_bank', 2, 100, 100))).toMatch(/opening_balance_rows_side_check/);
    expect(await refusal(row('difference', 3, 100, 0))).toMatch(/opening_balance_rows_section_check/);
    expect(await refusal(db.execute(sql`insert into opening_balance_rows(opening_id,section,line_no,doc_no) values(${opening},'party_dues',1001,'OLD-1')`))).toMatch(/opening_balance_rows_doc_check/);
  } finally {
    await drop();
  }
});
