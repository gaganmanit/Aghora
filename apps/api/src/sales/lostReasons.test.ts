import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { leads, quotations } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 8, 2.2 (research Q2): why we lose, from a short list. The clock is 22 Dec 2026, 10:30 IST.
let w: VoucherWorld;
let sequence = 0;
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return res.json(); };
const lostByReason = async () => ok(await go(w.manager, 'GET', '/api/sales/summary')).lostByReason;

async function lostLead(code: string | null, at: string) {
  await w.db.insert(leads).values({
    leadNo: 'LD/FIX/' + randomUUID(), name: 'Fictional lost client', phone: '9800012' + String(++sequence).padStart(3, '0'), source: 'walk_in',
    stage: 'lost', lostReason: 'Fictional note', lostReasonCode: code as never, stageChangedAt: new Date(at), createdBy: w.accountant.id,
  });
}

async function sentQuotation() {
  const n = ++sequence;
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional quote client ' + n, phone: '98990003' + String(n).padStart(2, '0'), source: 'walk_in' }), 201);
  const q = ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: '2026-12-22', validUntil: '2027-01-21', floors: [{ name: 'Ground floor', areaSqft: '1000' }],
    tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
    stages: DEFAULT_PAYMENT_STAGES,
  }), 201);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  return ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T05:00:00Z') });
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => { vi.useRealTimers(); await w?.ctx.close(); });

it('counts by reason in 90 days', async () => {
  await lostLead('price', '2026-12-01T06:00:00Z');
  await lostLead('price', '2026-10-01T06:00:00Z');
  await lostLead('no_response', '2026-12-20T06:00:00Z');
  // 100 days before 22 Dec 2026.
  await lostLead('price', '2026-09-13T06:00:00Z');
  expect(await lostByReason()).toEqual({ price: 2, no_response: 1 });
});

it('reason code required', async () => {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional code client', phone: '9899000499', source: 'walk_in' }), 201);
  const res = await go(w.accountant, 'POST', `/api/leads/${lead.id}/stage`, { stage: 'lost', reason: 'Went with a local contractor' });
  expect(res.statusCode, res.body).toBe(422);
  expect(res.json()).toEqual({ code: 'LOST_REASON_REQUIRED', message: 'Choose why from the list: price, another builder, budget, postponed, plot, no response or other.' });
  // "Other" still needs the note; the others do not.
  expect((await go(w.accountant, 'POST', `/api/leads/${lead.id}/stage`, { stage: 'lost', reasonCode: 'other' })).statusCode).toBe(400);
  const lost = ok(await go(w.accountant, 'POST', `/api/leads/${lead.id}/stage`, { stage: 'lost', reasonCode: 'other_builder' }));
  expect(lost).toMatchObject({ stage: 'lost', lostReasonCode: 'other_builder', lostReason: 'Chose another builder' });
  expect(await lostByReason()).toEqual({ price: 2, no_response: 1, other_builder: 1 });

  const q = await sentQuotation();
  const refused = await go(w.accountant, 'POST', `/api/quotations/${q.id}/decline`, { reason: 'Too costly' });
  expect(refused.statusCode, refused.body).toBe(422);
  expect(refused.json().code).toBe('LOST_REASON_REQUIRED');
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/decline`, { reasonCode: 'budget', reason: 'Home loan not sanctioned' }));
  const [row] = await w.db.select().from(quotations).where(eq(quotations.id, q.id));
  expect(row).toMatchObject({ outcome: 'declined', declineReasonCode: 'budget', outcomeNote: 'Home loan not sanctioned' });
  // A declined quotation counts while its lead is not lost.
  expect(await lostByReason()).toEqual({ price: 2, no_response: 1, other_builder: 1, budget: 1 });
  ok(await go(w.accountant, 'POST', `/api/leads/${q.leadId}/stage`, { stage: 'lost', reasonCode: 'budget' }));
  expect(await lostByReason()).toEqual({ price: 2, no_response: 1, other_builder: 1, budget: 1 });
});

it('old rows count as not given', async () => {
  await lostLead(null, '2026-12-10T06:00:00Z');
  expect(await lostByReason()).toEqual({ price: 2, no_response: 1, other_builder: 1, budget: 1, not_given: 1 });
});
