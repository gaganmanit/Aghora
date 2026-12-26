import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { addDays } from './common.js';
import { quotationChanges, type QuotationSnapshot } from './quotations.js';

// Pass 7, 2.4 (research Q3): each version after the first says what changed from the one before.
const base: QuotationSnapshot = {
  validUntil: '2027-01-21',
  terms: 'Fictional terms',
  tiers: [{ tier: 'essential', ratePaise: 180000 }, { tier: 'smart', ratePaise: 220000 }, { tier: 'premium', ratePaise: 260000 }],
  floors: [{ name: 'Ground floor', areaSqft: '1200.000' }],
  extras: [{ description: 'Sump tank', qty: '1.000', unit: 'job', ratePaise: 5000000 }],
  stages: [{ name: 'Advance', bps: 1000 }, { name: 'Plinth', bps: 9000 }],
};

describe('quotationChanges', () => {
  it('says nothing when nothing changed', () => {
    expect(quotationChanges(base, structuredClone(base))).toEqual([]);
  });
  it('lists areas, extras, stages, validity and terms in plain words', () => {
    const next: QuotationSnapshot = {
      ...structuredClone(base),
      validUntil: '2027-01-31',
      terms: 'New fictional terms',
      floors: [{ name: 'Ground floor', areaSqft: '1250.000' }, { name: 'First floor', areaSqft: '1000.000' }],
      extras: [{ description: 'Sump tank', qty: '1.000', unit: 'job', ratePaise: 5500000 }],
      stages: [{ name: 'Advance', bps: 1500 }, { name: 'Roof slab', bps: 8500 }],
    };
    expect(quotationChanges(base, next).map((c) => [c.label, c.from, c.to])).toEqual([
      ['Ground floor area', '1,200 sq ft', '1,250 sq ft'],
      ['Floor added', null, 'First floor, 1,000 sq ft'],
      ['Sump tank rate', '₹50,000 per job', '₹55,000 per job'],
      ['Advance share', '10%', '15%'],
      ['Stage removed', 'Plinth, 90%', null],
      ['Stage added', null, 'Roof slab, 85%'],
      ['Valid until', '21 Jan 2027', '31 Jan 2027'],
      ['Terms', 'Fictional terms', 'New fictional terms'],
    ]);
  });
});

let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return res.json(); };
beforeAll(async () => {
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => { await w?.ctx.close(); });

it('lists a rate change and an added extra', async () => {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional revising client', phone: '9899000301', source: 'walk_in' }), 201);
  const validUntil = addDays(today, 20);
  const v1 = ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: today, validUntil, floors: [{ name: 'Ground floor', areaSqft: '1200' }],
    tiers: [{ tier: 'essential', ratePaise: 180000 }, { tier: 'smart', ratePaise: 220000 }, { tier: 'premium', ratePaise: 260000 }],
    stages: [{ name: 'Advance', bps: 1000 }, { name: 'Handover', bps: 9000 }],
  }), 201);
  ok(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${v1.id}/approve`, {}));
  const v2 = ok(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/revise`, {}), 201);
  ok(await go(w.accountant, 'PATCH', `/api/quotations/${v2.id}`, {
    validUntil,
    tiers: [{ tier: 'essential', ratePaise: 180000 }, { tier: 'smart', ratePaise: 210000 }, { tier: 'premium', ratePaise: 260000 }],
    extras: [{ description: 'Boundary wall', qty: '120', unit: 'rft', ratePaise: 45000 }],
  }));
  const res = ok(await go(w.manager, 'GET', `/api/quotations/${v2.id}/changes`));
  expect(res.against).toEqual({ id: v1.id, version: 1 });
  expect(res.changes).toHaveLength(2);
  expect(res.changes).toMatchObject([
    { label: 'Smart rate', from: '₹2,200 per sq ft', to: '₹2,100 per sq ft' },
    { label: 'Extra added', from: null, to: 'Boundary wall, 120 rft' },
  ]);
});

it('first version has nothing to compare', async () => {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional first client', phone: '9899000302', source: 'walk_in' }), 201);
  const v1 = ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: today, validUntil: addDays(today, 20), floors: [{ name: 'Ground floor', areaSqft: '1200' }],
    tiers: [{ tier: 'essential', ratePaise: 180000 }, { tier: 'smart', ratePaise: 220000 }, { tier: 'premium', ratePaise: 260000 }],
    stages: [{ name: 'Advance', bps: 1000 }, { name: 'Handover', bps: 9000 }],
  }), 201);
  expect(ok(await go(w.accountant, 'GET', `/api/quotations/${v1.id}/changes`))).toEqual({ against: null, changes: [] });
  expect((await go(w.supervisor, 'GET', `/api/quotations/${v1.id}/changes`)).statusCode).toBe(403);
});
