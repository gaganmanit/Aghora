import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';
import { finalAccount } from './finalAccount.js';
import { signedBooking } from './signedBookingFixture.js';

// Pass 10, 2.3 (research B1): the client's final account at handover.
let w: BillWorld;
let b: Awaited<ReturnType<typeof signedBooking>>;
let clientDoc: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const FLOORS = [
  { name: 'Ground floor', areaSqft: '900' },
  { name: 'First floor', areaSqft: '920' },
];
async function document(meta: object) {
  const body = multipart({ meta: JSON.stringify({ title: 'Fictional signed paper', ...meta }) }, { filename: 'scan.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}
async function receive(amountPaise: number, tdsPaise = 0) {
  const { voucherId } = ok(
    await go(w.accountant, 'POST', `/api/bookings/${b.id}/receipts`, { kind: 'payment', date: '2026-12-22', cashBankAccountId: w.A['1110'], amountPaise, tdsPaise, ...(tdsPaise ? { tdsSection: '194C' } : {}) }),
    201,
  );
  await attachReceipt(w, voucherId);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
}

beforeAll(async () => {
  w = await billWorld();
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  b = await signedBooking(w);
  clientDoc = await document({ category: 'client', partyId: w.gstClientId });
  const extra = ok(await go(w.accountant, 'POST', `/api/bookings/${b.id}/extras`, { description: 'Puja room in teak (fictional)', amountPaise: 15_000_000 }), 201);
  ok(await go(w.manager, 'POST', `/api/booking-extras/${extra.id}/agree`, { note: 'Client replied YES (fictional)', documentId: clientDoc }));
  const credit = ok(await go(w.accountant, 'POST', `/api/bookings/${b.id}/credits`, { description: 'Flush doors instead of teak (fictional)', amountPaise: 3_000_000 }), 201);
  ok(await go(w.manager, 'POST', `/api/booking-credits/${credit.id}/agree`, { agreedDocumentId: clientDoc }));
  await receive(400_000_000, 4_000_000);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe("the client's final account", () => {
  it('starts at the agreed rate and the quoted floors', async () => {
    const fa = await finalAccount(w.db, b.id);
    expect(fa.saved).toBeNull();
    expect(fa.current).toMatchObject({ ratePaise: 170_000, agreedRatePaise: 170_000, totalAreaSqft: '1000.000', measuredValuePaise: 170_000_000, agreedValuePaise: 170_000_000, differencePaise: 0 });
  });

  it('a different rate needs a note', async () => {
    fails(await go(w.accountant, 'PUT', `/api/bookings/${b.id}/final-account`, { floors: FLOORS, ratePaise: 200_000 }), 422, 'FINAL_RATE_NEEDS_NOTE');
  });

  it('measured area, extras and credits give the total', async () => {
    ok(await go(w.accountant, 'PUT', `/api/bookings/${b.id}/final-account`, { floors: FLOORS, ratePaise: 200_000, rateNote: 'Rate as revised for the bigger first floor (fictional)' }));
    const fa = await finalAccount(w.db, b.id);
    expect(fa.current).toMatchObject({
      totalAreaSqft: '1820.000',
      ratePaise: 200_000,
      measuredValuePaise: 364_000_000,
      extrasPaise: 15_000_000,
      creditsPaise: 3_000_000,
      beforeGstPaise: 376_000_000,
      gstBps: 1800,
      gstPaise: 67_680_000,
      totalPaise: 443_680_000,
      receivedPaise: 400_000_000,
      tdsPaise: 4_000_000,
      balancePaise: 43_680_000,
      agreedValuePaise: 170_000_000,
      differencePaise: 194_000_000,
    });
    expect(fa.current.gstNote).toBe('GST at 18%: CA to confirm');
  });

  it('signing needs the scan', async () => {
    fails(await go(w.manager, 'POST', `/api/bookings/${b.id}/final-account/sign`, { signedOn: '2026-12-23' }), 422, 'FINAL_ACCOUNT_NEEDS_SCAN');
    const otherClients = await document({ category: 'client', partyId: w.clientId });
    fails(await go(w.manager, 'POST', `/api/bookings/${b.id}/final-account/sign`, { signedDocumentId: otherClients, signedOn: '2026-12-23' }), 422, 'FINAL_ACCOUNT_NEEDS_SCAN');
  });

  it('signed figures do not move', async () => {
    const scan = await document({ category: 'project', projectId: b.projectId });
    const signed = ok(await go(w.manager, 'POST', `/api/bookings/${b.id}/final-account/sign`, { signedDocumentId: scan, signedOn: '2026-12-23' }));
    expect(signed).toMatchObject({ saved: { status: 'signed', signedOn: '2026-12-23' }, balanceDueBy: '2026-12-30' });
    fails(await go(w.accountant, 'PUT', `/api/bookings/${b.id}/final-account`, { floors: FLOORS, ratePaise: 170_000 }), 409, 'FINAL_ACCOUNT_SIGNED');
    await receive(10_000_000);
    const fa = ok(await go(w.accountant, 'GET', `/api/bookings/${b.id}/final-account`));
    expect(fa.current.receivedPaise).toBe(410_000_000);
    expect(fa.snapshot.receivedPaise).toBe(400_000_000);
    expect(fa.snapshot.balancePaise).toBe(43_680_000);
    fails(await go(w.manager, 'POST', `/api/bookings/${b.id}/final-account/reopen`, { reason: 'Area typed wrong (fictional)' }), 403, 'FORBIDDEN');
    const reopened = ok(await go(w.owner, 'POST', `/api/bookings/${b.id}/final-account/reopen`, { reason: 'Area typed wrong (fictional)' }));
    expect(reopened.saved).toMatchObject({ status: 'draft', snapshot: null });
  });

  it('supervisor gets 403', async () => {
    fails(await go(w.supervisor, 'GET', `/api/bookings/${b.id}/final-account`), 403, 'FORBIDDEN');
    fails(await go(w.supervisor, 'PUT', `/api/bookings/${b.id}/final-account`, { floors: FLOORS, ratePaise: 170_000 }), 403, 'FORBIDDEN');
  });
});
