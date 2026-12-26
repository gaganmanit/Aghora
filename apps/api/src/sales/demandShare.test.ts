import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parties } from '../db/schema/masters.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 9, 2.4 (research B2): the posted demand goes to the client on WhatsApp with our bank details.
let w: BillWorld;
let bookingId: string;
const stageIds: string[] = [];
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const BANK = { accountName: 'Aghora Buildcon (fictional)', accountNo: '50200012345678', ifsc: 'HDFC0001234', bankName: 'HDFC Bank', upiId: 'aghora@hdfcbank' };
async function post(invoiceId: string) {
  ok(await go(w.accountant, 'POST', `/api/sales-invoices/${invoiceId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/sales-invoices/${invoiceId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}));
}
const demand = async (i: number, dueDate?: string) =>
  ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageIds[i]}/demand`, { invoiceDate: '2026-12-20', dueDate, earlyReason: 'Fictional stage done' }), 201).invoiceId as string;
const text = (invoiceId: string, user: Signed = w.accountant) => go(user, 'GET', `/api/sales-invoices/${invoiceId}/demand-text`);

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ phone: '9826012345' }).where(eq(parties.id, w.gstClientId));
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 90_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
  const rows = await w.db.insert(bookingStages).values([
    { bookingId, lineNo: 1, name: 'Plinth', bps: 5000, amountPaise: 45_000_000 },
    { bookingId, lineNo: 2, name: 'Roof slab', bps: 5000, amountPaise: 45_000_000 },
  ]).returning();
  stageIds.push(...rows.map((r) => r.id));
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

describe('demand on WhatsApp', () => {
  it('no bank details, no text', async () => {
    const invoiceId = await demand(1);
    await post(invoiceId);
    const res = ok(await text(invoiceId), 409);
    expect(res).toEqual({ code: 'CLIENT_BANK_MISSING', message: 'Add our bank details in Settings first, so the client knows where to pay.' });
  });

  it('the owner saves our bank details; a wrong IFSC is refused', async () => {
    expect((await go(w.owner, 'PUT', '/api/settings/company.client_bank', { value: { ...BANK, ifsc: 'HDFC1234' } })).statusCode).toBe(400);
    expect((await go(w.owner, 'PUT', '/api/settings/company.client_bank', { value: { ...BANK, swift: 'HDFCINBB' } })).statusCode).toBe(400);
    expect((await go(w.owner, 'PUT', '/api/settings/company.client_bank', { value: { ...BANK, accountName: undefined } })).statusCode).toBe(400);
    ok(await go(w.accountant, 'PUT', '/api/settings/company.client_bank', { value: BANK }), 403);
    ok(await go(w.owner, 'PUT', '/api/settings/company.client_bank', { value: BANK }));
  });

  it('stage demand text has the GST split and the IFSC', async () => {
    const invoiceId = await demand(0, '2026-12-31');
    await post(invoiceId);
    const share = ok(await text(invoiceId));
    expect(share.phone).toBe('9826012345');
    expect(share.text).toBe(
      'Dear Verma Developers, stage Plinth of your house is done. Amount ₹5,31,000 (₹4,50,000 + GST ₹81,000), due by 31 Dec 2026. ' +
        'Pay to Aghora Buildcon (fictional), A/c 50200012345678, IFSC HDFC0001234, UPI aghora@hdfcbank. – Aghora Buildcon',
    );
    expect(share.text).toContain('₹5,31,000 (₹4,50,000 + GST ₹81,000)');
    ok(await text(invoiceId, w.supervisor), 403);
  });

  it('draft invoice has none', async () => {
    const [extra] = await w.db.insert(bookingStages).values({ bookingId, lineNo: 3, name: 'Fictional finishing', bps: 100, amountPaise: 1_000_000 }).returning();
    const { invoiceId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${extra!.id}/demand`, { invoiceDate: '2026-12-20', earlyReason: 'Fictional stage done' }), 201);
    expect(ok(await text(invoiceId), 409).code).toBe('INVOICE_NOT_POSTED');
  });

  it('an agreed extra is named as one', async () => {
    const extra = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/extras`, { description: 'Puja room in teak', amountPaise: 8_500_000 }), 201);
    await setSetting(w.db, 'company.client_bank', { ...BANK, upiId: undefined });
    const body = multipart({ meta: JSON.stringify({ title: 'Fictional client reply YES', category: 'client', partyId: w.gstClientId }) }, { filename: 'reply.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
    const doc = ok(await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload }), 201);
    ok(await go(w.manager, 'POST', `/api/booking-extras/${extra.id}/agree`, { note: 'Client replied YES on WhatsApp', documentId: doc.id }));
    const { invoiceId } = ok(await go(w.accountant, 'POST', `/api/booking-extras/${extra.id}/demand`, { invoiceDate: '2026-12-20' }), 201);
    await post(invoiceId);
    const share = ok(await text(invoiceId));
    expect(share.text).toBe(
      'Dear Verma Developers, your agreed extra Puja room in teak. Amount ₹1,00,300 (₹85,000 + GST ₹15,300). ' +
        'Pay to Aghora Buildcon (fictional), A/c 50200012345678, IFSC HDFC0001234. – Aghora Buildcon',
    );
  });
});
