import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parties } from '../db/schema/masters.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { attachReceipt, billWorld, call, type BillWorld } from '../test/fixtures.js';

// Pass 8, 2.3 (research B1): the client's receipt, with the cheque or UTR number.
let w: BillWorld;
let bookingId: string;
let bank: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const receive = (body: object) =>
  call(w.app, w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date: '2026-12-22', cashBankAccountId: bank, ...body });
async function post(path: string, voucherId: string) {
  if (path === 'vouchers') await attachReceipt(w, voucherId);
  ok(await call(w.app, w.accountant, 'POST', `/api/${path}/${voucherId}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/${path}/${voucherId}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/${path}/${voucherId}/approve`, {}));
}
const receiptId = async (voucherId: string) =>
  ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${bookingId}`)).receipts.find((r: { voucherId: string }) => r.voucherId === voucherId).id as string;
const print = (id: string, user = w.accountant) => call(w.app, user, 'GET', `/api/bookings/${bookingId}/receipts/${id}`);

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ phone: '9876543210', address: '12 Arera Colony, Bhopal' }).where(eq(parties.id, w.gstClientId));
  const accounts = ok(await call(w.app, w.owner, 'GET', '/api/accounts'));
  bank = ok(await call(w.app, w.owner, 'POST', '/api/accounts', { code: '1121', name: 'Fictional SBI current', parentId: accounts.find((a: { code: string }) => a.code === '1120').id, isCashBank: true }), 201).id;
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 100_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
  const stages = await w.db.insert(bookingStages).values([
    { bookingId, lineNo: 1, name: 'Plinth', bps: 5000, amountPaise: 50_000_000 },
    { bookingId, lineNo: 2, name: 'Roof slab', bps: 5000, amountPaise: 50_000_000 },
  ]).returning();
  const { invoiceId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stages[0]!.id}/demand`, { invoiceDate: '2026-12-10', earlyReason: 'Fictional plinth done' }), 201);
  await post('sales-invoices', invoiceId);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('client receipt', () => {
  it('posted receipt with UTR and TDS', async () => {
    const { voucherId } = ok(await receive({ amountPaise: 50_000_000, tdsPaise: 500_000, tdsSection: '194-IA', instrumentRef: 'SBIN526351234567' }), 201);
    await post('vouchers', voucherId);
    const r = ok(await print(await receiptId(voucherId)));
    expect(r).toMatchObject({
      rvNo: expect.stringMatching(/^RV\//),
      date: '2026-12-22',
      client: { name: 'Verma Developers', address: '12 Arera Colony, Bhopal', phone: '9876543210' },
      projectName: 'Verma House',
      unitOrSite: 'Bhopal',
      amountPaise: 50_000_000,
      amountInWords: 'Five lakh rupees only',
      instrumentRef: 'SBIN526351234567',
      cashOrBank: 'bank',
      tdsPaise: 500_000,
      tdsSection: '194-IA',
      stageName: 'Plinth',
    });
    expect(r.bookingNo).toMatch(/^BK\/FIX\//);
    // Pass 8, 2.7: nothing of our cost or margin goes to the client.
    expect(JSON.stringify(r)).not.toMatch(/costRate|margin|Margin/);
    const booking = ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${bookingId}`));
    expect(booking.receipts.find((x: { voucherId: string }) => x.voucherId === voucherId).instrumentRef).toBe('SBIN526351234567');
  });

  it('a stage already paid is not named again; cash says cash', async () => {
    const { voucherId } = ok(await receive({ amountPaise: 1_000_000, cashBankAccountId: w.A['1110'] }), 201);
    await post('vouchers', voucherId);
    const r = ok(await print(await receiptId(voucherId)));
    expect(r).toMatchObject({ cashOrBank: 'cash', instrumentRef: null, tdsPaise: 0, tdsSection: null, stageName: null, amountInWords: 'Ten thousand rupees only' });
  });

  it('draft is refused', async () => {
    const { voucherId } = ok(await receive({ amountPaise: 2_000_000, instrumentRef: '004512' }), 201);
    const res = await print(await receiptId(voucherId));
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toEqual({ code: 'RECEIPT_NOT_POSTED', message: 'This receipt is not approved yet, so it cannot be printed or sent. Approve its voucher first.' });
  });

  it('supervisor 403', async () => {
    const { voucherId } = ok(await receive({ amountPaise: 3_000_000 }), 201);
    const res = await print(await receiptId(voucherId), w.supervisor);
    expect(res.statusCode).toBe(403);
  });
});
