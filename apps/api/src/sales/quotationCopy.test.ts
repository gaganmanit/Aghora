import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { addDays } from './common.js';

/** Pass 12, 1.3: copy a works quotation to another lead at today's list, and say when the list has moved. Fictional names and rates. */
let w: VoucherWorld;
let phone = 9826013000;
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

const LIST = [
  { trade: 'brickwork', description: 'Brickwork 9 inch (fictional rate)', unit: 'cum', costRatePaise: 600_000, sellRatePaise: 750_000 },
  { trade: 'plaster', description: 'Internal plaster 12 mm (fictional rate)', unit: 'sqft', costRatePaise: 2_200, sellRatePaise: 3_000 },
  { trade: 'putty_pop', description: 'Wall putty, 2 coats (fictional rate)', unit: 'sqft', costRatePaise: 1_000, sellRatePaise: 1_500 },
  { trade: 'painting', description: 'Plastic emulsion, 2 coats (fictional rate)', unit: 'sqft', costRatePaise: 1_800, sellRatePaise: 2_800 },
  { trade: 'flooring_tiling', description: 'Vitrified tiles, laying only (fictional rate)', unit: 'sqft', costRatePaise: 2_500, sellRatePaise: 3_500 },
] as const;
let rates: Array<{ id: string; trade: string; description: string; unit: string; sellRatePaise: number }> = [];

async function lead(name: string) {
  return ok(await go(w.accountant, 'POST', '/api/leads', { name, phone: String(++phone), source: 'referral', location: 'Fictional colony, Bhopal' }), 201) as { id: string };
}
const fromList = (r: (typeof rates)[number], qty: string) => ({ tradeRateId: r.id, trade: r.trade, description: r.description, unit: r.unit, qty, ratePaise: r.sellRatePaise });
async function approvedSix(leadId: string) {
  const lines = [...rates.map((r, i) => fromList(r, String(100 * (i + 1)))), { trade: 'other', description: 'Site cleaning (typed)', unit: 'lump_sum', qty: '1', ratePaise: 500_000 }];
  const q = ok(await go(w.accountant, 'POST', '/api/quotations', { leadId, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), lines, stages: [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }], terms: 'Fictional terms', notes: 'Fictional note' }), 201);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  return ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}`));
}
const setSell = async (r: (typeof rates)[number], sellRatePaise: number | null, active = true) => {
  const now = ok(await go(w.owner, 'GET', '/api/trade-rates')).find((x: { id: string }) => x.id === r.id);
  ok(await go(w.owner, 'PATCH', `/api/trade-rates/${r.id}`, { sellRatePaise, active, expectedUpdatedAt: now.updatedAt }));
};

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  for (const r of LIST) rates.push(ok(await go(w.owner, 'POST', '/api/trade-rates', r), 201));
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('copy a works quotation to another lead (1.3)', () => {
  it("copy a six-line quotation: new draft, version 1, today's rates, source unchanged", async () => {
    const source = await approvedSix((await lead('Mrs A. Sharma (fictional)')).id);
    await setSell(rates[3]!, 3_000);
    const to = await lead('Mr B. Verma (fictional)');
    const copy = ok(await go(w.accountant, 'POST', `/api/quotations/${source.id}/copy`, { leadId: to.id }), 201);
    expect(copy).toMatchObject({ status: 'draft', docNo: null, version: 1, kind: 'works', leadId: to.id, quoteDate: today, terms: 'Fictional terms', notes: 'Fictional note' });
    expect(copy.lines).toHaveLength(6);
    expect(copy.lines[3]).toMatchObject({ tradeRateId: rates[3]!.id, ratePaise: 3_000, listRatePaise: 3_000, copiedRatePaise: 2_800, keptAsTyped: false });
    for (const i of [0, 1, 2, 4]) expect(copy.lines[i]).toMatchObject({ ratePaise: source.lines[i].ratePaise, copiedRatePaise: null, keptAsTyped: false, qty: source.lines[i].qty });
    expect(copy.lines[5]).toMatchObject({ tradeRateId: null, description: 'Site cleaning (typed)', ratePaise: 500_000, copiedRatePaise: null });
    expect(copy.stages).toEqual(source.stages);
    expect(copy.copiedFrom).toMatchObject({ id: source.id, docNo: source.docNo, version: source.version });
    const after = ok(await go(w.accountant, 'GET', `/api/quotations/${source.id}`));
    expect(after.lines.map((l: { ratePaise: number }) => l.ratePaise)).toEqual(source.lines.map((l: { ratePaise: number }) => l.ratePaise));
    expect(after.status).toBe('posted');
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, copy.id));
    expect(audits.find((a) => a.action === 'copy')).toMatchObject({ after: { from: { id: source.id, docNo: source.docNo, version: source.version } } });
    await setSell(rates[3]!, 2_800);
  });

  it('an inactive list line is kept as typed and flagged', async () => {
    const source = await approvedSix((await lead('Ms C. Rao (fictional)')).id);
    await setSell(rates[4]!, 3_500, false);
    const copy = ok(await go(w.accountant, 'POST', `/api/quotations/${source.id}/copy`, { leadId: (await lead('Mr D. Joshi (fictional)')).id }), 201);
    expect(copy.lines[4]).toMatchObject({ tradeRateId: null, trade: 'flooring_tiling', unit: 'sqft', ratePaise: 3_500, keptAsTyped: true });
    await setSell(rates[4]!, 3_500, true);
  });

  it('a turnkey quotation cannot be copied', async () => {
    const l = await lead('Mr E. Khan (fictional)');
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', {
      leadId: l.id, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: [{ tier: 'essential', ratePaise: 145_000 }, { tier: 'smart', ratePaise: 155_000 }, { tier: 'premium', ratePaise: 170_000 }],
      stages: [{ name: 'Advance', bps: 10000 }],
    }), 201);
    refused(await go(w.accountant, 'POST', `/api/quotations/${q.id}/copy`, { leadId: (await lead('Mrs F. Gupta (fictional)')).id }), 422, 'COPY_WORKS_ONLY');
  });

  it('a lost lead is refused', async () => {
    const source = await approvedSix((await lead('Mr G. Mehta (fictional)')).id);
    const lost = await lead('Ms H. Iyer (fictional)');
    ok(await go(w.accountant, 'POST', `/api/leads/${lost.id}/stage`, { stage: 'lost', reasonCode: 'budget' }));
    refused(await go(w.accountant, 'POST', `/api/quotations/${source.id}/copy`, { leadId: lost.id }), 409, 'LEAD_CLOSED');
  });

  it("a draft shows the list's new rate", async () => {
    const l = await lead('Mr I. Das (fictional)');
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', { leadId: l.id, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), lines: [fromList(rates[3]!, '1450'), fromList(rates[1]!, '900')], stages: [{ name: 'On completion', bps: 10000 }] }), 201);
    expect(q.lines.map((x: { listNow: unknown }) => x.listNow)).toEqual([null, null]);
    await setSell(rates[3]!, 3_000);
    const read = ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}`));
    expect(read.lines[0].listNow).toEqual({ sellRatePaise: 3_000, active: true });
    expect(read.lines[1].listNow).toBeNull();
    // Nothing changes unless the user takes the list rate.
    expect(read.lines[0].ratePaise).toBe(2_800);
    await setSell(rates[3]!, 2_800);
  });
});
