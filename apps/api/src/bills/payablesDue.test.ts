import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { plusDays } from '../analytics/outstanding.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { postedBill } from '../test/bills.js';

/** Pass 8, 1.2: bills to pay in the next days, MSME micro and small suppliers first. */
let w: BillWorld;
const vendor = async (name: string, creditDays: number, msmeType: 'micro' | 'small' | 'medium' | null = null) =>
  ((await w.db.insert(parties).values({ type: 'vendor', name, creditDays, msmeType }).returning({ id: parties.id }))[0]!).id;

beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('bills to pay', () => {
  it('due in 7 days, MSME first', async () => {
    const today = todayIst();
    const late = await vendor('Old Dues Traders', 0);
    const micro = await vendor('Micro Bricks', 5, 'micro');
    const medium = await vendor('Medium Steel', 3, 'medium');
    const far = await vendor('Far Credit Co', 30);
    await postedBill(w, late, 'OD-1', plusDays(today, -10), 300_000);
    await postedBill(w, micro, 'MB-1', today, 200_000);
    await postedBill(w, medium, 'MS-1', today, 100_000);
    await postedBill(w, far, 'FC-1', today, 400_000);
    const res = await call(w.app, w.accountant, 'GET', '/api/payables/due?days=7');
    expect(res.statusCode, res.body).toBe(200);
    const rows = res.json() as Array<{ partyName: string; kind: string; dueDate: string; outstandingPaise: number; msmeType: string | null }>;
    expect(rows.map((r) => [r.partyName, r.dueDate, r.outstandingPaise])).toEqual([
      ['Micro Bricks', plusDays(today, 5), 200_000],
      ['Old Dues Traders', plusDays(today, -10), 300_000],
      ['Medium Steel', plusDays(today, 3), 100_000],
    ]);
    expect(rows[0]).toMatchObject({ kind: 'purchase_bill', msmeType: 'micro' });
    const none = await call(w.app, w.accountant, 'GET', '/api/payables/due?days=0');
    expect(none.json().map((r: { partyName: string }) => r.partyName)).toEqual(['Old Dues Traders']);
    expect((await call(w.app, w.supervisor, 'GET', '/api/payables/due?days=7')).statusCode).toBe(403);
  });
});
