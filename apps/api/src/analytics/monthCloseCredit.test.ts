import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { inputBill, outputInvoice } from '../gst/testing.js';

/** Pass 10, 1.3: month close's GSTR-3B estimate reads the carried credit. */
let w: BillWorld;
beforeAll(async () => {
  w = await billWorld();
  await inputBill(w, 'NOV-1', '2026-11-10', 100_000_000, 1800);
  await outputInvoice(w, '2026-12-10', 250_000_000, 1200);
  await inputBill(w, 'DEC-1', '2026-12-12', 160_000_000, 500);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('month close', () => {
  it('month close estimate uses the carried credit', async () => {
    const res = await call(w.app, w.accountant, 'GET', '/api/dashboard/month-close?month=2026-12');
    expect(res.statusCode, res.body).toBe(200);
    const gstr3b = res.json().taxDates.find((t: { kind: string; period: string }) => t.kind === 'gstr3b' && t.period === '2026-12');
    expect(gstr3b.amountPaise).toBe(4_000_000);
  });
});
