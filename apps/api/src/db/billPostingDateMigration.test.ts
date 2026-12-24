import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purchaseBills } from './schema/bills.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { billWorld, type BillWorld } from '../test/fixtures.js';
import { postedBill } from '../bills/testing.js';

/** Pass 10, 1.1: 0094 gives every existing bill a posting date equal to its bill date, and runs twice without harm. */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0094_purchase_bill_posting_date.sql'), 'utf8');

let w: BillWorld;
async function runMigration() {
  await w.db.transaction(async (tx) => {
    for (const s of MIGRATION.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
  });
}

beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w.ctx.close();
});

describe('migration 0094', () => {
  it('existing bills are posted on their bill date, and it runs twice', async () => {
    const id = await postedBill(w, w.contractorId, 'OLD-1', '2026-11-12', 1_000_000);
    // As before 0094: no posting date column at all.
    await w.db.execute(sql.raw('ALTER TABLE "purchase_bills" DROP COLUMN "posting_date"'));
    await runMigration();
    await runMigration();
    const [row] = await w.db.select({ billDate: purchaseBills.billDate, postingDate: purchaseBills.postingDate }).from(purchaseBills).where(eq(purchaseBills.id, id));
    expect(row).toEqual({ billDate: '2026-11-12', postingDate: '2026-11-12' });
    const bad = await w.db.execute(sql`update purchase_bills set posting_date = '2026-11-11' where id = ${id}`).catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(Error);
    // Since 0112 (review M-14) a missing posting date is filled from the bill date, never left null.
    await w.db.execute(sql`update purchase_bills set posting_date = null where id = ${id}`);
    const [filled] = await w.db.select({ postingDate: purchaseBills.postingDate }).from(purchaseBills).where(eq(purchaseBills.id, id));
    expect(filled!.postingDate).toBe('2026-11-12');
  });

  it('review M-14: after 0112 the Pass 9 image can still save and edit bills', async () => {
    const id = await postedBill(w, w.contractorId, 'P9-SRC', '2026-11-20', 1_000_000);
    // Pass 9 inserts a bill with no posting date: it is posted on its bill date.
    const inserted = await w.db.execute<{ id: string; posting_date: string }>(sql`
      insert into purchase_bills (party_id, bill_no, bill_no_norm, bill_date, fy, project_id, place_of_supply, inter_state,
        taxable_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise, tds_paise, payable_paise, created_by)
      select party_id, 'P9-NEW', 'P9NEW', '2026-11-25', fy, project_id, place_of_supply, inter_state,
        taxable_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise, tds_paise, payable_paise, created_by
      from purchase_bills where id = ${id}
      returning id, posting_date::text`);
    const p9 = inserted.rows[0]!;
    expect(p9.posting_date).toBe('2026-11-25');
    // Pass 9 edits the draft's bill date later: the posting date follows it.
    await w.db.execute(sql`update purchase_bills set bill_date = '2026-11-28' where id = ${p9.id}`);
    // And earlier: a posting date the check accepts is left alone.
    const [later] = await w.db.select({ postingDate: purchaseBills.postingDate }).from(purchaseBills).where(eq(purchaseBills.id, p9.id));
    expect(later!.postingDate).toBe('2026-11-28');
    await w.db.execute(sql`update purchase_bills set bill_date = '2026-11-26' where id = ${p9.id}`);
    const [kept] = await w.db.select({ postingDate: purchaseBills.postingDate }).from(purchaseBills).where(eq(purchaseBills.id, p9.id));
    expect(kept!.postingDate).toBe('2026-11-28');
    // Pass 10 still cannot set a posting date before the bill date.
    const bad = await w.db.execute(sql`update purchase_bills set posting_date = '2026-11-01' where id = ${p9.id}`).catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(Error);
    // 0112 runs twice.
    const m = readFileSync(join(MIGRATIONS_DIR, '0112_purchase_bill_posting_date_fill.sql'), 'utf8');
    for (let i = 0; i < 2; i++) await w.db.transaction(async (tx) => {
      for (const s of m.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
    });
  });
});
