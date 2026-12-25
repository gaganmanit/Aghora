import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DEFAULT_PAYMENT_STAGES, QUOTE_FOLLOW_UP_DAYS } from '@aghora/shared';
import { leadFollowUps, leads } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { salesSummary } from './summary.js';

// Pass 7, 2.3 (research Q2): sending a quotation books a call for the lead's owner.
// The clock is 22 Dec 2026, 10:30 IST for the whole file.
let w: VoucherWorld;
let sequence = 0;
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return res.json(); };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T05:00:00Z') });
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => { vi.useRealTimers(); await w?.ctx.close(); });

/** An approved quotation, not yet sent, for a lead owned by the manager. */
async function approved(validUntil: string) {
  const n = ++sequence;
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional call client ' + n, phone: '98990002' + String(n).padStart(2, '0'), source: 'walk_in' }), 201);
  await w.db.update(leads).set({ assignedTo: w.manager.id }).where(eq(leads.id, lead.id));
  const q = ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: '2026-12-22', validUntil, floors: [{ name: 'Ground floor', areaSqft: '1000' }],
    tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
    stages: DEFAULT_PAYMENT_STAGES,
  }), 201);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  return ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
}
const openCalls = (leadId: string) => w.db.select().from(leadFollowUps).where(and(eq(leadFollowUps.leadId, leadId), eq(leadFollowUps.status, 'open')));

it('sending books a call three days later', async () => {
  expect(QUOTE_FOLLOW_UP_DAYS).toBe(3);
  const q = await approved('2027-01-21');
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  const calls = await openCalls(q.leadId);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ dueDate: '2026-12-25', purpose: `Call about ${q.docNo} v1`, assignedTo: w.manager.id, createdBy: w.accountant.id });
});

it('never later than the validity date', async () => {
  const q = await approved('2026-12-23');
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  const calls = await openCalls(q.leadId);
  expect(calls.map((c) => c.dueDate)).toEqual(['2026-12-23']);
});

it('an earlier open call is enough', async () => {
  const q = await approved('2027-01-21');
  ok(await go(w.manager, 'POST', `/api/leads/${q.leadId}/follow-ups`, { dueDate: '2026-12-24', purpose: 'Discuss the drawings' }), 201);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  const calls = await openCalls(q.leadId);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.purpose).toBe('Discuss the drawings');
});

it('expiring count', async () => {
  const before = (await salesSummary(w.db, '2026-12-22')).quotes.quotesExpiringIn7Days;
  const q = await approved('2026-12-28');
  expect((await salesSummary(w.db, '2026-12-22')).quotes.quotesExpiringIn7Days).toBe(before);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  // Sent, open and valid to 28 Dec: within 22–29 Dec.
  expect((await salesSummary(w.db, '2026-12-22')).quotes.quotesExpiringIn7Days).toBe(before + 1);
  // The earlier test's quotation valid to 23 Dec counts too; one valid to 21 Jan does not.
  expect(before).toBe(1);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'smart' }));
  expect((await salesSummary(w.db, '2026-12-22')).quotes.quotesExpiringIn7Days).toBe(before);
});
