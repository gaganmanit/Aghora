import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bookings } from '../db/schema/sales.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok } from '../test/worksBills.js';

/** Pass 13, 2.6 (research B4): the client who sent a referral lead, and the leads a client sent. Fictional names. */
let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const refused = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
let phone = 9826030000;
const lead = (over: Record<string, unknown> = {}) => go(w.accountant, 'POST', '/api/leads', { name: `Mr B. Joshi ${++phone} (fictional)`, phone: String(phone), source: 'referral', referredByPartyId: w.clientId, ...over });

beforeAll(async () => {
  w = await voucherWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the referrer on a lead (Pass 13, 2.6)', () => {
  it('a referrer on a non-referral lead is refused', async () => {
    refused(await lead({ source: 'walk_in' }), 422, 'REFERRER_NOT_REFERRAL');
    // Only a client can be the one who sent it.
    const [vendor] = ok(await go(w.accountant, 'GET', '/api/parties')).filter((p: { type: string }) => p.type !== 'client');
    if (vendor) refused(await lead({ referredByPartyId: vendor.id }), 422, 'REFERRER_NOT_CLIENT');
    // A referral lead names its client; changing the source away keeps the rule.
    const l = ok(await lead(), 201);
    expect(l).toMatchObject({ referredByPartyId: w.clientId, referredByName: expect.any(String) });
    refused(await go(w.accountant, 'PATCH', `/api/leads/${l.id}`, { source: 'walk_in' }), 422, 'REFERRER_NOT_REFERRAL');
    ok(await go(w.accountant, 'PATCH', `/api/leads/${l.id}`, { source: 'walk_in', referredByPartyId: null }));
  });

  it("the client's page counts leads sent", async () => {
    const before = ok(await go(w.manager, 'GET', `/api/parties/${w.clientId}/referrals`));
    const a = ok(await lead(), 201);
    ok(await lead(), 201);
    // One of them books.
    await w.db.insert(bookings).values({ bookingNo: `BK/REF/${a.id.slice(0, 6)}`, kind: 'turnkey', projectId: w.projectId, clientPartyId: w.clientId, leadId: a.id, bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 100_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id });
    const r = ok(await go(w.manager, 'GET', `/api/parties/${w.clientId}/referrals`));
    expect(r.sent - before.sent).toBe(2);
    expect(r.booked - before.booked).toBe(1);
    refused(await go(w.supervisor, 'GET', `/api/parties/${w.clientId}/referrals`), 403, 'FORBIDDEN');
  });
});
