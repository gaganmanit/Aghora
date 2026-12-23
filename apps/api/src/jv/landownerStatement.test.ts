import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { projects } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, SAMPLE, upload, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

// Pass 7, 2.8 (research J2): what a revenue-share JV owes the landowners, less the advance paid.
let w: VoucherWorld;
let projectId: string;
let revenueJv: { id: string; tranches: { id: string; kind: string }[] };
let areaJv: { id: string };
const date = '2026-12-20';
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };
async function postVoucher(id: string) {
  ok(await upload(w.app, w.accountant, { docType: 'voucher', docId: id }, { filename: 'slip.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, user, 'POST', `/api/vouchers/${id}/${action}`, {}));
}
const parcel = (over: object) => ({
  name: 'Fictional parcel', village: 'Kolar', district: 'Bhopal', khasraNos: '7/1', areaSqft: '40000', status: 'active', projectId,
  landowners: [{ name: 'Fictional landowner', shareBps: 10000 }], tranches: [], ...over,
});

beforeAll(async () => {
  w = await voucherWorld();
  // Receipts here land in Cash in Hand above the cash receipt limit (Pass 9, 1.2), which is tested in vouchers/cashLimits.test.ts.
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  const [p] = await w.db.insert(projects).values({ code: 'JVR-1', name: 'Fictional revenue share', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  projectId = p!.id;
  revenueJv = ok(await call(w.app, w.manager, 'POST', '/api/jv', parcel({
    shareModel: 'revenue', ownerShareBps: 3000, advancePaise: 100_000_000,
    tranches: [{ name: 'Fictional advance', kind: 'advance', amountPaise: 100_000_000 }],
  })), 201);
  areaJv = ok(await call(w.app, w.manager, 'POST', '/api/jv', parcel({ name: 'Fictional area parcel', shareModel: 'area', ownerShareBps: 4000 })), 201);
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID(), kind: 'turnkey', projectId, clientPartyId: w.clientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 2_000_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  const receive = (amountPaise: number, kind = 'payment') => call(w.app, w.accountant, 'POST', `/api/bookings/${b!.id}/receipts`, { kind, date, cashBankAccountId: w.A['1110'], amountPaise });
  // ₹1 crore posted (₹60 lakh + ₹40 lakh, the second with TDS: the gross counts); a draft does not count.
  await postVoucher(ok(await receive(600_000_000), 201).voucherId);
  await postVoucher(ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${b!.id}/receipts`, { kind: 'payment', date, cashBankAccountId: w.A['1110'], amountPaise: 400_000_000, tdsPaise: 4_000_000, tdsSection: '194-IA' }), 201).voucherId);
  ok(await receive(50_000_000), 201);
  const advance = revenueJv.tranches.find((t) => t.kind === 'advance')!;
  await postVoucher(ok(await call(w.app, w.accountant, 'POST', `/api/jv/tranches/${advance.id}/pay`, { date, cashBankAccountId: w.A['1110'], amountPaise: 100_000_000 }), 201).voucherId);
});
afterAll(async () => { await w?.ctx.close(); });

it('revenue share less advance', async () => {
  const s = ok(await call(w.app, w.accountant, 'GET', `/api/jv/${revenueJv.id}/landowner-statement`));
  expect(s).toEqual({
    collectionsPaise: 1_000_000_000,
    shareBps: 3000,
    sharePaise: 300_000_000,
    advancePaidPaise: 100_000_000,
    depositPaidPaise: 0,
    balancePaise: 200_000_000,
    note: 'TDS under 194-IC at 10% applies to money paid to the landowners. CA to confirm.',
  });
});

it('area-share JV returns 409 NOT_REVENUE_SHARE', async () => {
  const res = await call(w.app, w.accountant, 'GET', `/api/jv/${areaJv.id}/landowner-statement`);
  expect(res.statusCode, res.body).toBe(409);
  expect(res.json().code).toBe('NOT_REVENUE_SHARE');
});

it('supervisor gets 403', async () => {
  expect((await call(w.app, w.supervisor, 'GET', `/api/jv/${revenueJv.id}/landowner-statement`)).statusCode).toBe(403);
});
