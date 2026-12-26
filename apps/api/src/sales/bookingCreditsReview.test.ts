import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { billWorld, call, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';

/**
 * Pass 10 review M-4 (an agreed credit after the last demand goes on an invoice that can take it),
 * M-5 (a credit whose note was cancelled can have its note made again) and M-12 (the same credit
 * entered twice while the first is proposed).
 */
let w: BillWorld;
let signedChange: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const propose = (bookingId: string, body: object = {}) =>
  go(w.accountant, 'POST', `/api/bookings/${bookingId}/credits`, { description: 'Granite flooring replaced by vitrified tiles (fictional)', amountPaise: 30_000_000, ...body });
const agree = (creditId: string) => go(w.manager, 'POST', `/api/booking-credits/${creditId}/agree`, { agreedDocumentId: signedChange });

/** A booked turnkey booking: Slab ₹9,00,000 and a small last stage, Handover ₹1,00,000, at 18%. Both demanded and posted. */
async function demandedBooking() {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/REV/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 100_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  const stages = await w.db.insert(bookingStages).values([
    { bookingId: b!.id, lineNo: 1, name: 'Slab', bps: 9000, amountPaise: 90_000_000 },
    { bookingId: b!.id, lineNo: 2, name: 'Handover', bps: 1000, amountPaise: 10_000_000 },
  ]).returning();
  const invoices: string[] = [];
  for (const s of stages) {
    const { invoiceId } = ok(await go(w.accountant, 'POST', `/api/bookings/${b!.id}/stages/${s.id}/demand`, { invoiceDate: '2026-12-20', earlyReason: 'Fictional stage done' }), 201);
    ok(await go(w.accountant, 'POST', `/api/sales-invoices/${invoiceId}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/sales-invoices/${invoiceId}/verify`, {}));
    ok(await go(w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}));
    invoices.push(invoiceId);
  }
  return { id: b!.id, slabInvoice: invoices[0]!, handoverInvoice: invoices[1]! };
}

beforeAll(async () => {
  w = await billWorld();
  const body = multipart({ meta: JSON.stringify({ title: 'Signed change (fictional)', category: 'project', projectId: w.projectId }) }, { filename: 'change.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  signedChange = ok(await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload }), 201).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('review M-4, M-5 and M-12: agreed credits after the last demand', () => {
  let b: Awaited<ReturnType<typeof demandedBooking>>;
  let creditId: string;
  let firstNote: string;

  it('M-12: the same credit entered twice while the first is proposed is refused', async () => {
    b = await demandedBooking();
    creditId = ok(await propose(b.id), 201).id;
    const again = await propose(b.id, { description: '  granite flooring replaced by vitrified tiles (fictional) ' });
    fails(again, 409, 'CREDIT_SAME_OPEN');
    expect(JSON.parse(again.body).message).toContain('CR-1');
    // A different amount is another credit.
    ok(await propose(b.id, { amountPaise: 1_000_000 }), 201);
  });

  it('M-4: a ₹3,00,000 credit goes on the slab demand when the latest invoice is too small', async () => {
    const agreed = ok(await agree(creditId));
    expect(agreed.state).toBe('credit_note');
    firstNote = agreed.creditNoteId;
    const note = ok(await go(w.accountant, 'GET', `/api/sales-credit-notes/${firstNote}`));
    expect(note).toMatchObject({ invoiceId: b.slabInvoice, taxablePaise: 30_000_000, status: 'draft' });
  });

  it('M-5: once the note is discarded the credit waits, and its note can be made again', async () => {
    ok(await go(w.manager, 'POST', `/api/sales-credit-notes/${firstNote}/discard`, {}));
    const list = ok(await go(w.accountant, 'GET', `/api/bookings/${b.id}/credits`));
    const c = list.credits.find((x: { id: string }) => x.id === creditId);
    expect(c).toMatchObject({ state: 'waiting', noteAgain: true });
    fails(await go(w.accountant, 'POST', `/api/booking-credits/${creditId}/credit-note`, {}), 403, 'FORBIDDEN');
    const again = ok(await go(w.manager, 'POST', `/api/booking-credits/${creditId}/credit-note`, {}));
    expect(again.state).toBe('credit_note');
    expect(again.creditNoteId).not.toBe(firstNote);
    const note = ok(await go(w.accountant, 'GET', `/api/sales-credit-notes/${again.creditNoteId}`));
    expect(note).toMatchObject({ invoiceId: b.slabInvoice, taxablePaise: 30_000_000 });
    // While its note is live it is not waiting.
    fails(await go(w.manager, 'POST', `/api/booking-credits/${creditId}/credit-note`, {}), 409, 'CREDIT_NOT_WAITING');
  });
});
