import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { raBills } from './schema/contracts.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { billWorld, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder, postedRaBill, verifiedMeasurement } from '../test/workOrders.js';

/** Pass 11, 3.8: 0126 gives every existing RA bill a posting date equal to its bill date, and runs twice. */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0126_ra_bill_posting_date.sql'), 'utf8');

let w: BillWorld;
async function runMigration() {
  await w.db.transaction(async (tx) => {
    for (const s of MIGRATION.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
  });
}

beforeAll(async () => {
  w = await billWorld();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('migration 0126', () => {
  it('existing RA bills are posted on their bill date, and it runs twice', async () => {
    const gupta = await contractor(w, 'Gupta Masonry (fictional)', 'ABCPG1234K');
    const wo = await issuedWorkOrder(w, gupta, 'Brickwork', { qty: '200' });
    await verifiedMeasurement(w, wo, '2026-12-10', '15');
    const ra = await postedRaBill(w, wo.id, '2026-12-12');
    // As before 0126: no posting date column at all (and so no trigger on it).
    await w.db.execute(sql.raw('DROP TRIGGER IF EXISTS ra_bills_fill_posting_date ON "ra_bills"'));
    await w.db.execute(sql.raw('ALTER TABLE "ra_bills" DROP COLUMN "posting_date"'));
    await runMigration();
    await runMigration();
    const [row] = await w.db.select({ billDate: raBills.billDate, postingDate: raBills.postingDate }).from(raBills).where(eq(raBills.id, ra.id));
    expect(row).toEqual({ billDate: '2026-12-12', postingDate: '2026-12-12' });
    // The check: never before the bill date.
    const bad = await w.db.execute(sql`update ra_bills set posting_date = '2026-12-11' where id = ${ra.id}`).catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(Error);
    // The trigger: a missing posting date is filled from the bill date, never left null.
    await w.db.execute(sql`update ra_bills set posting_date = null where id = ${ra.id}`);
    const [filled] = await w.db.select({ postingDate: raBills.postingDate }).from(raBills).where(eq(raBills.id, ra.id));
    expect(filled!.postingDate).toBe('2026-12-12');
    const idx = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_indexes where indexname = 'ra_bills_posting_date_idx'`);
    expect(idx.rows[0]!.n).toBe(1);
  });
});
