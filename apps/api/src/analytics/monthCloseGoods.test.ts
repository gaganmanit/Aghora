import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/** Pass 10, 1.2: month close's goods-not-billed check opens the list, not the empty ledger. */
let w: BillWorld;
beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('month close', () => {
  it('goods not billed links to the list', async () => {
    const res = await call(w.app, w.accountant, 'GET', '/api/dashboard/month-close?month=2026-11');
    expect(res.statusCode, res.body).toBe(200);
    const check = res.json().checks.find((c: { id: string }) => c.id === 'goods_not_billed');
    expect(check.link.startsWith('/reports?tab=goods-not-billed')).toBe(true);
    expect(check.link).toContain('asOf=2026-11-30');
  });
});
