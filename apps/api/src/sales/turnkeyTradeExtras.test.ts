import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { quotationExtras, tradeRates } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { addDays } from './common.js';

/** Pass 11, 2b.5: a line of the trade rate list as an extra on a whole-house quotation. Fictional names and rates. */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
let wp: { id: string; description: string; sellRatePaise: number };

const turnkey = (leadId: string, extras: unknown[]) => ({
  leadId, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
  tiers: [{ tier: 'essential', ratePaise: 145_000 }, { tier: 'smart', ratePaise: 155_000 }, { tier: 'premium', ratePaise: 170_000 }],
  extras, stages: DEFAULT_PAYMENT_STAGES,
});

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  wp = ok(await go(w.owner, 'POST', '/api/trade-rates', { trade: 'waterproofing', description: 'Terrace waterproofing, 2 coats (fictional rate)', unit: 'sqft', costRatePaise: 4_500, sellRatePaise: 6_500 }), 201);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('trade lines as extras on a whole-house quotation (Pass 11, 2b.5)', () => {
  it('a waterproofing line from the list is an extra on every tier', async () => {
    const before = ok(await go(w.owner, 'GET', '/api/trade-rates'));
    const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mr D. Kapoor (fictional)', phone: '9826000301', source: 'referral' }), 201);
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', turnkey(lead.id, [{ tradeRateId: wp.id, description: wp.description, qty: '800', unit: 'whatever', ratePaise: 6_000 }])), 201);
    expect(q.kind).toBe('turnkey');
    // 800 sq ft × ₹60 = ₹48,000 on every tier; the unit is the list's.
    expect(q.extras).toEqual([{ tradeRateId: wp.id, description: wp.description, qty: '800.000', unit: 'sq ft', ratePaise: 6_000, amountPaise: 4_800_000 }]);
    for (const t of q.tiers) expect(t.extrasPaise).toBe(4_800_000);
    expect(ok(await go(w.owner, 'GET', '/api/trade-rates'))).toEqual(before);
    const [row] = await w.db.select().from(quotationExtras).where(eq(quotationExtras.quotationId, q.id));
    expect(row).toMatchObject({ tradeRateId: wp.id, costRatePaise: 4_500 });
  });

  it("an extra's cost is not in the quotation for an accountant", async () => {
    const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mrs E. Gupta (fictional)', phone: '9826000302', source: 'referral' }), 201);
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', turnkey(lead.id, [
      { tradeRateId: wp.id, description: wp.description, qty: '500', unit: 'sq ft', ratePaise: 6_500 },
      { description: 'Boundary wall (typed)', qty: '1', unit: 'lot', ratePaise: 15_000_000 },
    ])), 201);
    expect(JSON.stringify(q.extras)).not.toMatch(/costRatePaise|marginBps/);
    expect(JSON.stringify(ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}`)).extras)).not.toMatch(/costRatePaise/);
    const owner = ok(await go(w.owner, 'GET', `/api/quotations/${q.id}`));
    expect(owner.extras[0]).toMatchObject({ costRatePaise: 4_500, marginBps: 3077 });
    expect(owner.extras[1]).toMatchObject({ tradeRateId: null, costRatePaise: null, marginBps: null });
    expect(JSON.stringify(ok(await go(w.owner, 'GET', `/api/quotations/${q.id}?print=1`)).extras)).not.toMatch(/costRatePaise/);
  });

  it('an inactive list line is refused as a new extra, and kept on a draft that has it', async () => {
    const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mr F. Mishra (fictional)', phone: '9826000303', source: 'referral' }), 201);
    const extra = { tradeRateId: wp.id, description: wp.description, qty: '100', unit: 'sq ft', ratePaise: 6_500 };
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', turnkey(lead.id, [extra])), 201);
    await w.db.update(tradeRates).set({ active: false }).where(eq(tradeRates.id, wp.id));
    try {
      const other = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Ms G. Shah (fictional)', phone: '9826000304', source: 'referral' }), 201);
      const res = await go(w.accountant, 'POST', '/api/quotations', turnkey(other.id, [extra]));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().code).toBe('TRADE_RATE_INACTIVE');
      ok(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { notes: 'Still the same extra', expectedUpdatedAt: q.updatedAt }));
    } finally {
      await w.db.update(tradeRates).set({ active: true }).where(eq(tradeRates.id, wp.id));
    }
  });

  it("review M-2: a change of the list's unit does not change an extra already on a quote", async () => {
    const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mr H. Bose (fictional)', phone: '9826000305', source: 'referral' }), 201);
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', turnkey(lead.id, [{ tradeRateId: wp.id, description: wp.description, qty: '300', unit: 'sq ft', ratePaise: 6_500 }])), 201);
    await w.db.update(tradeRates).set({ unit: 'rft' }).where(eq(tradeRates.id, wp.id));
    try {
      const saved = ok(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { notes: 'Saved after the list changed', expectedUpdatedAt: q.updatedAt }));
      expect(saved.extras[0]).toMatchObject({ unit: 'sq ft', qty: '300.000' });
    } finally {
      await w.db.update(tradeRates).set({ unit: 'sqft' }).where(eq(tradeRates.id, wp.id));
    }
  });
});
