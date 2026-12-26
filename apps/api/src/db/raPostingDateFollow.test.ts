import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { raBills } from './schema/contracts.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder, verifiedMeasurement } from '../test/workOrders.js';

/**
 * Pass 11 review M-14: after 0126, an image rolled back to Pass 10 (which knows nothing of an RA
 * bill's posting date) could move a draft's bill date earlier and leave the posting date behind,
 * then post on the bill date. 0132's trigger moves the posting date with the bill date when the bill
 * was posted on its own date and the writer does not set posting dates. Names are fictional.
 */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0132_ra_bill_posting_date_follow.sql'), 'utf8');

let w: BillWorld;
let gupta: string;
let n = 0;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const dates = async (id: string) =>
  (await w.db.select({ billDate: raBills.billDate, postingDate: raBills.postingDate }).from(raBills).where(eq(raBills.id, id)))[0];
/** A draft RA bill on a new work order (one bill in progress per order). */
async function draft(billDate: string, postingDate?: string): Promise<string> {
  const wo = await issuedWorkOrder(w, gupta, `Brickwork ${++n}`, { qty: '200' });
  await verifiedMeasurement(w, wo, '2026-12-01', '15');
  return ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate, ...(postingDate ? { postingDate } : {}), deductions: [] }), 201).id as string;
}

beforeAll(async () => {
  w = await billWorld();
  gupta = await contractor(w, 'Gupta Masonry (fictional)', 'ABCPG1234K');
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('migration 0132', () => {
  it('runs twice', async () => {
    for (let i = 0; i < 2; i++) {
      await w.db.transaction(async (tx) => {
        for (const s of MIGRATION.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
      });
    }
  });

  it('a Pass 10 style edit that moves the bill date earlier moves the posting date with it', async () => {
    const id = await draft('2026-12-12');
    // Pass 10 code sets the bill date and never names the posting date.
    await w.db.execute(sql`update ra_bills set bill_date = '2026-12-05' where id = ${id}`);
    expect(await dates(id)).toEqual({ billDate: '2026-12-05', postingDate: '2026-12-05' });
  });

  it('a bill posted late keeps its posting date under a Pass 10 style edit', async () => {
    const id = await draft('2026-12-10', '2026-12-20');
    await w.db.execute(sql`update ra_bills set bill_date = '2026-12-08' where id = ${id}`);
    expect(await dates(id)).toEqual({ billDate: '2026-12-08', postingDate: '2026-12-20' });
  });

  it("this pass's own edit keeps the posting date it chose", async () => {
    const id = await draft('2026-12-12');
    const saved = ok(await call(w.app, w.accountant, 'PATCH', `/api/ra-bills/${id}`, { billDate: '2026-12-10', postingDate: '2026-12-12' }));
    expect(saved).toMatchObject({ billDate: '2026-12-10', postingDate: '2026-12-12' });
    expect(await dates(id)).toEqual({ billDate: '2026-12-10', postingDate: '2026-12-12' });
  });
});
