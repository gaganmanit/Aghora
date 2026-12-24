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
    const nul = await w.db.execute(sql`update purchase_bills set posting_date = null where id = ${id}`).catch((e: unknown) => e);
    expect(nul).toBeInstanceOf(Error);
  });
});
