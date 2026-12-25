import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { quotationLines, tradeRates } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { addDays } from './common.js';

/** Pass 11, 2b.3 and 2b.4: a works quotation, priced lines from the trade rate list. Fictional names and rates. */

let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const refused = (res: { statusCode: number; body: string; json(): any }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
};

/** Nine lines of the list, one per trade, with our cost and the selling rate. */
const NINE = [
  { trade: 'earthwork', description: 'Excavation in ordinary soil (fictional rate)', unit: 'cum', costRatePaise: 25_000, sellRatePaise: 35_000 },
  { trade: 'pcc', description: 'PCC 1:4:8 below footings (fictional rate)', unit: 'cum', costRatePaise: 520_000, sellRatePaise: 650_000 },
  { trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6 (fictional rate)', unit: 'cum', costRatePaise: 600_000, sellRatePaise: 750_000 },
  { trade: 'plaster', description: 'Internal plaster 12 mm (fictional rate)', unit: 'sqft', costRatePaise: 2_200, sellRatePaise: 3_000 },
  { trade: 'waterproofing', description: 'Terrace waterproofing (fictional rate)', unit: 'sqft', costRatePaise: 4_500, sellRatePaise: 6_500 },
  { trade: 'flooring_tiling', description: 'Vitrified tiles 600 x 600, laying only (fictional rate)', unit: 'sqft', costRatePaise: 2_500, sellRatePaise: 3_500 },
  { trade: 'painting', description: 'Plastic emulsion, 2 coats on putty (fictional rate)', unit: 'sqft', costRatePaise: 1_800, sellRatePaise: 2_800 },
  { trade: 'electrical', description: 'Point wiring with switch (fictional rate)', unit: 'point', costRatePaise: 85_000, sellRatePaise: 120_000 },
  { trade: 'fabrication', description: 'MS grill fabrication (fictional rate)', unit: 'kg', costRatePaise: 9_000, sellRatePaise: 13_000 },
] as const;
const QTY = ['40', '3.5', '12', '2400', '900', '1100', '3200', '45', '180'];
let rates: Array<{ id: string; trade: string; description: string; unit: string; costRatePaise: number; sellRatePaise: number }> = [];

async function lead(name = 'Mr R. Kulkarni (fictional)', phone = '9826000201') {
  return ok(await go(w.accountant, 'POST', '/api/leads', { name, phone, source: 'referral', location: 'Arera Colony, Bhopal' }), 201) as { id: string };
}
const fromList = (r: (typeof rates)[number], qty: string, ratePaise = r.sellRatePaise) => ({ tradeRateId: r.id, trade: r.trade, description: r.description, unit: r.unit, qty, ratePaise });
const works = (leadId: string, lines: unknown[], extra: Record<string, unknown> = {}) => ({
  leadId, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), lines,
  stages: [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }], ...extra,
});

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', '23AAAFA1234B1Z9');
  for (const r of NINE) rates.push(ok(await go(w.owner, 'POST', '/api/trade-rates', r), 201));
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('a works quotation (Pass 11, 2b.3)', () => {
  it('a painting-only quotation of 1,200 sq ft at ₹28', async () => {
    const l = await lead('Mrs P. Joshi (fictional)', '9826000202');
    const painting = rates.find((r) => r.trade === 'painting')!;
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList(painting, '1200')])), 201);
    expect(q).toMatchObject({ kind: 'works', floors: [], tiers: [], extras: [], gstBps: 1800 });
    expect(q.lines).toHaveLength(1);
    expect(q.lines[0]).toMatchObject({ trade: 'painting', unit: 'sqft', qty: '1200.000', ratePaise: 2800, listRatePaise: 2800, amountPaise: 3_360_000, sac: null });
    expect(q.works).toEqual({ taxablePaise: 3_360_000, cgstPaise: 302_400, sgstPaise: 302_400, roundOffPaise: 0, totalPaise: 3_964_800 });
    // It goes through approval like any quotation and takes its QT number there.
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    const approved = ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    expect(approved.status).toBe('posted');
    expect(approved.docNo).toMatch(/^QT\//);
  });

  it('nine trades, one rate changed on the quote, the list unchanged', async () => {
    const listBefore = ok(await go(w.owner, 'GET', '/api/trade-rates'));
    const l = await lead('Mr S. Verma (fictional)', '9826000203');
    const lines = rates.map((r, i) => fromList(r, QTY[i]!, r.trade === 'brickwork' ? 700_000 : r.sellRatePaise));
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, lines)), 201);
    expect(q.lines).toHaveLength(9);
    const brick = q.lines.find((x: { trade: string }) => x.trade === 'brickwork');
    expect(brick).toMatchObject({ ratePaise: 700_000, listRatePaise: 750_000, amountPaise: 8_400_000 });
    expect(q.works.taxablePaise).toBe(q.lines.reduce((s: number, x: { amountPaise: number }) => s + x.amountPaise, 0));
    // A cut on one line is a small discount on the listed value, for the approval rule.
    expect(q.discountBps).toBeGreaterThan(0);
    // Edit the rate again on the draft; the list stays exactly as it was.
    const edited = ok(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { lines: lines.map((x) => (x.trade === 'brickwork' ? { ...x, ratePaise: 720_000 } : x)), expectedUpdatedAt: q.updatedAt }));
    expect(edited.lines.find((x: { trade: string }) => x.trade === 'brickwork').ratePaise).toBe(720_000);
    expect(ok(await go(w.owner, 'GET', '/api/trade-rates'))).toEqual(listBefore);
  });

  it('a typed line has no list rate and no cost', async () => {
    const l = await lead('Mr T. Das (fictional)', '9826000204');
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [{ trade: 'other', description: 'Site cleaning after work', unit: 'lump_sum', qty: '1', ratePaise: 500_000 }])), 201);
    expect(q.lines[0]).toMatchObject({ tradeRateId: null, listRatePaise: null, sac: null, amountPaise: 500_000 });
    const [row] = await w.db.select().from(quotationLines).where(eq(quotationLines.quotationId, q.id));
    expect(row!.costRatePaise).toBeNull();
    expect(q.discountBps).toBe(0);
  });

  it('no lines is refused', async () => {
    const l = await lead('Mr U. Rao (fictional)', '9826000205');
    const res = await go(w.accountant, 'POST', '/api/quotations', works(l.id, []));
    expect(res.statusCode, res.body).toBe(400);
    expect(res.body).toContain('Add at least one line of work');
  });

  it('floors or tiers on a works quotation are refused', async () => {
    const l = await lead('Mr V. Iyer (fictional)', '9826000206');
    const painting = rates.find((r) => r.trade === 'painting')!;
    const res = await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList(painting, '100')], { floors: [{ name: 'Ground floor', areaSqft: '1000' }] }));
    expect(res.statusCode, res.body).toBe(400);
    expect(res.body).toContain('A trade works quotation has no floors or tiers');
  });

  it('a turnkey quotation without floors is refused as today', async () => {
    const l = await lead('Mr W. Bose (fictional)', '9826000207');
    const res = await go(w.accountant, 'POST', '/api/quotations', {
      leadId: l.id, quoteDate: today, validUntil: addDays(today, 30),
      tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
      stages: [{ name: 'Advance', bps: 10000 }],
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.body).toContain('Add the built-up area of at least one floor');
  });

  it('an inactive list line is refused', async () => {
    const [made] = await w.db.insert(tradeRates).values({ trade: 'demolition', description: 'Breaking old floor (fictional, retired)', unit: 'sqft', sellRatePaise: 1500, active: false }).returning();
    const l = await lead('Mr X. Nair (fictional)', '9826000208');
    refused(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [{ tradeRateId: made!.id, trade: 'demolition', description: made!.description, unit: 'sqft', qty: '10', ratePaise: 1500 }])), 422, 'TRADE_RATE_INACTIVE');
  });

  it('an existing quotation reads as turnkey', async () => {
    const l = await lead('Mrs Y. Khan (fictional)', '9826000209');
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', {
      leadId: l.id, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
      stages: [{ name: 'Advance', bps: 10000 }],
    }), 201);
    expect(q).toMatchObject({ kind: 'turnkey', lines: [], works: null });
    expect(q.tiers).toHaveLength(3);
  });

  it('a cut below the list goes to the owner', async () => {
    await setSetting(w.db, 'sales.manager_discount_limit_bps', 1000);
    const l = await lead('Mr Z. Pillai (fictional)', '9826000210');
    const painting = rates.find((r) => r.trade === 'painting')!;
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList(painting, '1000', 2240)])), 201);
    expect(q.discountBps).toBe(2000);
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    expect((await go(w.manager, 'POST', `/api/quotations/${q.id}/approve`, {})).statusCode).toBe(403);
    expect(ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {})).status).toBe('posted');
  });

  it("the cost is kept when the list's cost changes", async () => {
    const l = await lead('Mrs A. Menon (fictional)', '9826000211');
    const plaster = rates.find((r) => r.trade === 'plaster')!;
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList(plaster, '500')])), 201);
    const now = ok(await go(w.owner, 'GET', '/api/trade-rates')).find((r: { id: string }) => r.id === plaster.id);
    ok(await go(w.owner, 'PATCH', `/api/trade-rates/${plaster.id}`, { costRatePaise: 2_600, sellRatePaise: 3_400, expectedUpdatedAt: now.updatedAt }));
    const saved = ok(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { notes: 'Client asked for the plaster only', expectedUpdatedAt: q.updatedAt }));
    expect(saved.lines[0]).toMatchObject({ ratePaise: 3_000, listRatePaise: 3_000 });
    const [row] = await w.db.select().from(quotationLines).where(eq(quotationLines.quotationId, q.id));
    expect(row!.costRatePaise).toBe(2_200);
    // A new quotation takes the list as it is now.
    const fresh = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList({ ...plaster, sellRatePaise: 3_400 }, '500')])), 201);
    const [freshRow] = await w.db.select().from(quotationLines).where(eq(quotationLines.quotationId, fresh.id));
    expect(freshRow).toMatchObject({ costRatePaise: 2_600, listRatePaise: 3_400 });
  });
});

describe('Pass 11 review: the list does not move a quote, and each line is checked', () => {
  it("M-2: a change of the list's unit, trade, SAC or GST does not change a draft quote's line", async () => {
    const l = await lead('Mr V. Iyer (fictional)', '9826000212');
    const putty = ok(await go(w.owner, 'POST', '/api/trade-rates', { trade: 'painting', description: 'Wall putty, 2 coats (fictional rate)', unit: 'sqft', costRatePaise: 900, sellRatePaise: 1_400, sac: '995472', gstBps: 1800 }), 201);
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList(putty, '800')])), 201);
    expect(q.lines[0]).toMatchObject({ trade: 'painting', unit: 'sqft', sac: '995472', gstBps: 1800 });
    const now = ok(await go(w.owner, 'GET', '/api/trade-rates')).find((r: { id: string }) => r.id === putty.id);
    ok(await go(w.owner, 'PATCH', `/api/trade-rates/${putty.id}`, { unit: 'rft', trade: 'plaster', sac: '995473', gstBps: 1200, expectedUpdatedAt: now.updatedAt }));
    const saved = ok(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { notes: 'Saved again after the list changed', expectedUpdatedAt: q.updatedAt }));
    expect(saved.lines[0]).toMatchObject({ trade: 'painting', unit: 'sqft', sac: '995472', gstBps: 1800, qty: '800.000', ratePaise: 1_400 });
    // A new quotation takes the list as it is now.
    const fresh = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList({ ...putty, trade: 'plaster', unit: 'rft' }, '800')])), 201);
    expect(fresh.lines[0]).toMatchObject({ trade: 'plaster', unit: 'rft', sac: '995473', gstBps: 1200 });
  });

  it('M-3: one line cut deep goes to the owner even when another line is above the list', async () => {
    await setSetting(w.db, 'sales.manager_discount_limit_bps', 1000);
    const l = await lead('Mrs W. Joshi (fictional)', '9826000213');
    const painting = rates.find((r) => r.trade === 'painting')!;
    const flooring = rates.find((r) => r.trade === 'flooring_tiling')!;
    // Painting 25% below the list (₹21 for ₹28); flooring 20% above it (₹42 for ₹35).
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList(painting, '1000', 2_100), fromList(flooring, '1000', 4_200)])), 201);
    expect(q.discountBps).toBe(2500);
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    expect((await go(w.manager, 'POST', `/api/quotations/${q.id}/approve`, {})).statusCode).toBe(403);
    expect(ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {})).status).toBe('posted');
  });
});

describe('our cost and the margin on a works quotation (Pass 11, 2b.4)', () => {
  it('the owner and the manager see cost and margin; the accountant and the print do not', async () => {
    const l = await lead('Mrs B. Saxena (fictional)', '9826000212');
    const painting = rates.find((r) => r.trade === 'painting')!;
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList(painting, '1200'), { trade: 'other', description: 'Site cleaning', unit: 'lump_sum', qty: '1', ratePaise: 500_000 }])), 201);
    // The accountant who made it reads no cost.
    expect(JSON.stringify(q)).not.toMatch(/costRatePaise|worksMargin/);
    for (const user of [w.owner, w.manager]) {
      const seen = ok(await go(user, 'GET', `/api/quotations/${q.id}`));
      expect(seen.lines[0]).toMatchObject({ costRatePaise: 1800, marginBps: 3571 });
      expect(seen.lines[1]).toMatchObject({ costRatePaise: null, marginBps: null });
      expect(seen.worksMargin).toEqual({ salePaise: 3_360_000, costPaise: 2_160_000, marginPaise: 1_200_000, marginBps: 3571, linesWithoutCost: 1 });
    }
    expect(JSON.stringify(ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}`)))).not.toMatch(/costRatePaise|worksMargin/);
    expect(JSON.stringify(ok(await go(w.owner, 'GET', `/api/quotations/${q.id}?print=1`)))).not.toMatch(/costRatePaise|worksMargin/);
  });

  it('a line below cost saves and approves', async () => {
    const l = await lead('Mr C. Dubey (fictional)', '9826000213');
    const painting = rates.find((r) => r.trade === 'painting')!;
    // ₹17 against our cost of ₹18: below cost, and it still saves. It is 39% below the list, so the owner approves.
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', works(l.id, [fromList(painting, '100', 1700)])), 201);
    const seen = ok(await go(w.owner, 'GET', `/api/quotations/${q.id}`));
    expect(seen.lines[0].marginBps).toBe(-588);
    expect(seen.worksMargin.marginPaise).toBe(-10_000);
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    expect(ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {})).status).toBe('posted');
  });
});
