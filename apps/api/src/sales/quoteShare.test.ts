import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 9, 2.1 (research Q1): the text that goes with the quotation PDF on WhatsApp.
// The clock is 23 Dec 2026, 10:30 IST for the whole file.
let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return res.json(); };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T05:00:00Z') });
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => { vi.useRealTimers(); await w?.ctx.close(); });

let n = 0;
async function draft() {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mrs A. Sharma', phone: `98260123${String(++n).padStart(2, '0')}`, source: 'walk_in', location: 'Kolar Road, Bhopal' }), 201);
  return ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: '2026-12-23', validUntil: '2027-01-15', siteLocation: 'Plot 12, Kolar Road, Bhopal',
    floors: [{ name: 'Ground floor', areaSqft: '1000' }, { name: 'First floor', areaSqft: '800' }],
    tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
    stages: DEFAULT_PAYMENT_STAGES,
  }), 201);
}
async function approve(id: string) {
  ok(await go(w.accountant, 'POST', `/api/quotations/${id}/submit`, {}));
  return ok(await go(w.owner, 'POST', `/api/quotations/${id}/approve`, {}));
}

it('text names the version, rates and validity', async () => {
  const v1 = await approve((await draft()).id);
  const v2 = ok(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/revise`, {}), 201);
  ok(await go(w.accountant, 'PATCH', `/api/quotations/${v2.id}`, { validUntil: '2027-01-22' }));
  const posted = await approve(v2.id);
  const share = ok(await go(w.accountant, 'GET', `/api/quotations/${posted.id}/share-text`));
  expect(share.phone).toBe('9826012301');
  expect(share.text).toBe(
    `Dear Mrs A. Sharma, our quotation ${posted.docNo} v2 for your 1,800 sq ft house at Plot 12, Kolar Road, Bhopal: ` +
      'Essential ₹1,450, Smart ₹1,550, Premium ₹1,700 per sq ft before GST. Valid till 22 Jan 2027. – Aghora Buildcon',
  );
  expect(share.text).toContain(`${posted.docNo} v2`);
  expect(share.text).toContain('Valid till 22 Jan 2027');
  expect(share.filename).toBe(`${posted.docNo.replaceAll('/', '-')}-v2.pdf`);
  expect(share.text.length).toBeLessThanOrEqual(1000);
});

it('draft has no share text', async () => {
  const q = await draft();
  const res = ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}/share-text`), 409);
  expect(res.code).toBe('QUOTE_NOT_POSTED');
  expect(res.message).toBe('Only an approved quotation can be sent to the client. Send it for approval first.');
});

it('supervisor cannot read it', async () => {
  const q = await approve((await draft()).id);
  ok(await go(w.supervisor, 'GET', `/api/quotations/${q.id}/share-text`), 403);
});
