import { afterAll, beforeAll, expect, it } from 'vitest';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { quoteTiers } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { addDays } from './common.js';

// Pass 7, 2.2 (research Q1): the approver sees the margin over our cost; it is never printed.
let w: VoucherWorld;
let leadId: string;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return res.json(); };
const card = async () => w.db.select().from(quoteTiers);
async function setCost(tier: 'essential' | 'smart' | 'premium', costRatePaise: number | null) {
  const t = (await card()).find((r) => r.tier === tier)!;
  return ok(await go(w.owner, 'PUT', `/api/quote-tiers/${tier}`, { ratePaise: t.ratePaise, tagline: t.tagline, specs: t.specs, costRatePaise }));
}
const quote = async () => ok(await go(w.accountant, 'POST', '/api/quotations', {
  leadId, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
  tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 220000 }, { tier: 'premium', ratePaise: 240000 }],
  stages: DEFAULT_PAYMENT_STAGES,
}), 201);
const tierOf = (q: { tiers: Array<{ tier: string }> }, tier: string) => q.tiers.find((t) => t.tier === tier) as Record<string, unknown>;

beforeAll(async () => {
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  leadId = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional rate client', phone: '9899000071', source: 'walk_in' }), 201).id;
});
afterAll(async () => { await w?.ctx.close(); });

it('margin from cost and rate', async () => {
  const saved = await setCost('smart', 180000);
  expect(saved.costRatePaise).toBe(180000);
  const q = await quote();
  const owner = ok(await go(w.owner, 'GET', `/api/quotations/${q.id}`));
  expect(tierOf(owner, 'smart')).toMatchObject({ costRatePaise: 180000, marginBps: 1818 });
  const manager = ok(await go(w.manager, 'GET', `/api/quotations/${q.id}`));
  expect(tierOf(manager, 'smart')).toMatchObject({ costRatePaise: 180000, marginBps: 1818 });
  // The quotation keeps the cost it was made with; a revision copies it forward.
  await setCost('smart', 200000);
  expect(tierOf(ok(await go(w.owner, 'GET', `/api/quotations/${q.id}`)), 'smart')).toMatchObject({ costRatePaise: 180000 });
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  const v2 = ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/revise`, {}), 201);
  expect(tierOf(ok(await go(w.owner, 'GET', `/api/quotations/${v2.id}`)), 'smart')).toMatchObject({ costRatePaise: 180000, marginBps: 1818 });
  // A thin margin blocks nothing: the owner decides.
  await setCost('smart', null);
});

it('no cost means margin not known', async () => {
  await setCost('premium', null);
  const q = await quote();
  expect(tierOf(ok(await go(w.owner, 'GET', `/api/quotations/${q.id}`)), 'premium')).toMatchObject({ costRatePaise: null, marginBps: null });
});

it('print payload has no cost', async () => {
  await setCost('essential', 120000);
  const q = await quote();
  const printPayload = ok(await go(w.owner, 'GET', `/api/quotations/${q.id}?print=1`));
  expect(JSON.stringify(printPayload)).not.toContain('cost');
  expect(JSON.stringify(printPayload)).not.toContain('margin');
  const agreement = ok(await go(w.owner, 'GET', `/api/quotations/${q.id}/agreement`));
  expect(JSON.stringify(agreement)).not.toContain('cost');
});

it('sales executive does not receive cost', async () => {
  await setCost('smart', 180000);
  const q = await quote();
  const seen = ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}`));
  expect(JSON.stringify(seen)).not.toContain('cost');
  expect(JSON.stringify(seen)).not.toContain('margin');
  const rateCard = ok(await go(w.accountant, 'GET', '/api/quote-tiers'));
  expect(JSON.stringify(rateCard)).not.toContain('cost');
  expect(JSON.stringify(ok(await go(w.manager, 'GET', '/api/quote-tiers')))).toContain('costRatePaise');
  // Only the owner sets it.
  const t = (await card()).find((r) => r.tier === 'smart')!;
  expect(ok(await go(w.manager, 'PUT', '/api/quote-tiers/smart', { ratePaise: t.ratePaise, tagline: t.tagline, specs: t.specs, costRatePaise: 1 }), 403).code).toBe('FORBIDDEN');
  // An older client that sends no cost keeps the cost on the card.
  ok(await go(w.owner, 'PUT', '/api/quote-tiers/smart', { ratePaise: t.ratePaise, tagline: t.tagline, specs: t.specs }));
  expect((await card()).find((r) => r.tier === 'smart')!.costRatePaise).toBe(180000);
});
