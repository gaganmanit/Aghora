import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../db/schema/documents.js';
import { salesInvoices } from '../db/schema/bills.js';
import { parties } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { billWorld, call, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 8, 2.1 (research Q1): extra work a client asks for after the agreement.
let w: BillWorld;
let bookingId: string;
let replyDoc: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const add = (body: object = {}, id = bookingId, user: Signed = w.accountant) =>
  call(w.app, user, 'POST', `/api/bookings/${id}/extras`, { description: 'Puja room in teak', amountPaise: 8_500_000, ...body });
const act = (user: Signed, extraId: string, action: string, body: object) => call(w.app, user, 'POST', `/api/booking-extras/${extraId}/${action}`, body);

async function booking(stage: 'booked' | 'pre_booking') {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID(), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: stage === 'booked' ? '2026-12-01' : null, agreementValuePaise: 300_000_000, gstBps: 1800, stage, createdBy: w.accountant.id,
  }).returning();
  return b!.id;
}

async function clientDocument(partyId: string) {
  const body = multipart({ meta: JSON.stringify({ title: 'Fictional client reply YES', category: 'client', partyId }) }, { filename: 'reply.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ phone: '9876543210' }).where(eq(parties.id, w.gstClientId));
  bookingId = await booking('booked');
  replyDoc = await clientDocument(w.gstClientId);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('client extras', () => {
  it('agreed extra raises a GST invoice', async () => {
    const extra = ok(await add(), 201);
    expect(extra).toMatchObject({ extraNo: 1, status: 'proposed', amountPaise: 8_500_000 });
    const docId = await clientDocument(w.gstClientId);
    const agreed = ok(await act(w.manager, extra.id, 'agree', { note: 'Client replied YES on WhatsApp', documentId: docId }));
    expect(agreed).toMatchObject({ status: 'agreed', agreedDocumentId: docId, agreedNote: 'Client replied YES on WhatsApp' });
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, extra.id));
    expect(audits.map((a) => a.action)).toContain('agree');

    const { invoiceId } = ok(await act(w.accountant, extra.id, 'demand', { invoiceDate: '2026-12-20', dueDate: '2026-12-27' }), 201);
    const [inv] = await w.db.select().from(salesInvoices).where(eq(salesInvoices.id, invoiceId));
    expect(inv).toMatchObject({ totalPaise: 10_030_000, cgstPaise: 765_000, sgstPaise: 765_000, taxablePaise: 8_500_000, partyId: w.gstClientId, projectId: w.projectId, status: 'draft' });
    const lines = ok(await call(w.app, w.accountant, 'GET', `/api/sales-invoices/${invoiceId}`)).lines;
    expect(lines.map((l: { description: string }) => l.description)).toEqual(['Extra 1: Puja room in teak']);

    const detail = ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${bookingId}`));
    expect(detail.extrasAgreedPaise).toBe(8_500_000);
    expect(detail.extras).toEqual([expect.objectContaining({ id: extra.id, extraNo: 1, status: 'agreed', invoiceId, demandedAt: expect.any(String), dueDate: '2026-12-27' })]);
  });

  it('not agreed is refused', async () => {
    const extra = ok(await add({ description: 'Higher parapet, 4 ft' }), 201);
    fails(await act(w.accountant, extra.id, 'demand', { invoiceDate: '2026-12-20' }), 409, 'EXTRA_NOT_AGREED');
  });

  it('only owner or manager agrees', async () => {
    const extra = ok(await add({ description: 'Vitrified tiles instead of ceramic' }), 201);
    fails(await act(w.accountant, extra.id, 'agree', { note: 'Client said yes', documentId: replyDoc }), 403, 'FORBIDDEN');
    fails(await act(w.manager, extra.id, 'agree', { note: 'ok', documentId: replyDoc }), 400, 'VALIDATION');
    // The client's reply must be filed in Documents first (owner ruling).
    fails(await act(w.manager, extra.id, 'agree', { note: 'Client said yes on call' }), 422, 'EXTRA_DOCUMENT');
    ok(await act(w.owner, extra.id, 'agree', { note: 'Client said yes on call', documentId: replyDoc }));
  });

  it('numbers run per booking', async () => {
    const other = await booking('booked');
    const a = ok(await add({}, other), 201);
    const b = ok(await add({ description: 'Extra balcony grill' }, other), 201);
    expect([a.extraNo, b.extraNo]).toEqual([1, 2]);
  });

  it('second demand refused', async () => {
    const extra = ok(await add({ description: 'Solar water heater points' }), 201);
    ok(await act(w.manager, extra.id, 'agree', { note: 'Client replied YES', documentId: replyDoc }));
    ok(await act(w.accountant, extra.id, 'demand', { invoiceDate: '2026-12-20' }), 201);
    fails(await act(w.accountant, extra.id, 'demand', { invoiceDate: '2026-12-21' }), 409, 'EXTRA_ALREADY_DEMANDED');
  });

  it('withdraw after demand refused', async () => {
    const extra = ok(await add({ description: 'Wardrobe in master bedroom' }), 201);
    ok(await act(w.manager, extra.id, 'agree', { note: 'Client replied YES', documentId: replyDoc }));
    ok(await act(w.accountant, extra.id, 'demand', { invoiceDate: '2026-12-20' }), 201);
    fails(await act(w.manager, extra.id, 'withdraw', { reason: 'Client changed mind' }), 409, 'EXTRA_ALREADY_DEMANDED');

    const before = ok(await add({ description: 'Terrace waterproofing' }), 201);
    const gone = ok(await act(w.manager, before.id, 'withdraw', { reason: 'Client changed mind' }));
    expect(gone).toMatchObject({ status: 'withdrawn', withdrawnReason: 'Client changed mind' });
    fails(await act(w.manager, before.id, 'agree', { note: 'Client replied YES', documentId: replyDoc }), 409, 'EXTRA_WITHDRAWN');
  });

  it('a booking not yet executed takes no extras', async () => {
    const pre = await booking('pre_booking');
    fails(await add({}, pre), 409, 'BOOKING_NOT_EXECUTED');
  });

  it("a document of another client is refused", async () => {
    const extra = ok(await add({ description: 'Extra electrical points' }), 201);
    const otherDoc = await clientDocument(w.clientId);
    fails(await act(w.manager, extra.id, 'agree', { note: 'Client replied YES', documentId: otherDoc }), 422, 'EXTRA_DOCUMENT');
  });

  it('the share text asks the client for a yes and names no cost or margin', async () => {
    const extra = ok(await add({ description: 'Puja room in teak' }), 201);
    const share = ok(await call(w.app, w.accountant, 'GET', `/api/booking-extras/${extra.id}/share-text`));
    expect(share).toEqual({
      phone: '9876543210',
      text: 'Dear Verma Developers, as discussed: Puja room in teak. Extra cost ₹85,000 + GST. Please reply YES to confirm. – Aghora Buildcon',
    });
    expect(share.text).not.toMatch(/costRate|margin|Margin/);
    fails(await call(w.app, w.supervisor, 'GET', `/api/booking-extras/${extra.id}/share-text`), 403, 'FORBIDDEN');
  });
});
