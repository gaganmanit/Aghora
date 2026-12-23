import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parties } from '../db/schema/masters.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, type BillWorld } from '../test/fixtures.js';

// Pass 8, 2.4 (research B2): the client's statement and a WhatsApp reminder of an overdue demand.
// The clock is 22 Dec 2026, 10:30 IST.
let w: BillWorld;
let bookingId: string;
let otherBookingNo: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
async function post(path: string, id: string) {
  if (path === 'vouchers') await attachReceipt(w, id);
  ok(await call(w.app, w.accountant, 'POST', `/api/${path}/${id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/${path}/${id}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/${path}/${id}/approve`, {}));
}

/** A booked turnkey contract with stages of the given amounts (no GST, to keep the sums plain). */
async function booking(clientId: string, stages: Array<[string, number]>) {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: clientId,
    bookingDate: '2026-11-01', agreementDate: '2026-11-01', agreementValuePaise: stages.reduce((s, [, a]) => s + a, 0), gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  const rows = await w.db.insert(bookingStages).values(stages.map(([name, amountPaise], i) => ({ bookingId: b!.id, lineNo: i + 1, name, bps: Math.round(10000 / stages.length), amountPaise }))).returning();
  return { id: b!.id, bookingNo: b!.bookingNo, stageIds: rows.map((r) => r.id) };
}
async function demand(id: string, stageId: string, invoiceDate: string, dueDate: string) {
  const { invoiceId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${id}/stages/${stageId}/demand`, { invoiceDate, dueDate, earlyReason: 'Fictional stage done' }), 201);
  await post('sales-invoices', invoiceId);
}
async function receive(id: string, date: string, amountPaise: number) {
  const { voucherId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${id}/receipts`, { kind: 'payment', date, cashBankAccountId: w.A['1110'], amountPaise }), 201);
  await post('vouchers', voucherId);
}
const reminder = (id: string) => call(w.app, w.accountant, 'GET', `/api/bookings/${id}/reminder-text`);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T05:00:00Z') });
  w = await billWorld();
  // These receipts land in Cash in Hand for amounts above the cash receipt limit (Pass 9, 1.2), which is tested in vouchers/cashLimits.test.ts.
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  await w.db.update(parties).set({ phone: '9876543210' }).where(eq(parties.id, w.gstClientId));
  const b = await booking(w.gstClientId, [['Plinth', 100_000_000], ['Roof slab', 50_000_000], ['Finishing', 50_000_000]]);
  bookingId = b.id;
  await demand(b.id, b.stageIds[0]!, '2026-11-25', '2026-12-01');
  await demand(b.id, b.stageIds[1]!, '2026-12-08', '2026-12-15');
  await receive(b.id, '2026-12-10', 120_000_000);
  // Another client, also overdue: nothing of theirs may reach this client.
  const other = await booking(w.clientId, [['Fictional other plinth', 70_000_000]]);
  otherBookingNo = other.bookingNo;
  await demand(other.id, other.stageIds[0]!, '2026-11-20', '2026-12-01');
}, 90_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

describe('client reminder', () => {
  it('balance and overdue stage', async () => {
    const r = ok(await reminder(bookingId));
    expect(r.phone).toBe('9876543210');
    expect(r.text).toContain('Balance due today ₹3,00,000');
    expect(r.text).toContain('Roof slab');
    expect(r.text).toBe('Dear Verma Developers, stage Roof slab of ₹5,00,000 was due on 15 Dec 2026. Balance due today ₹3,00,000. – Aghora Buildcon');
    expect(r.text).not.toMatch(/costRate|margin|Margin/);
  });

  it('the statement stages show what is paid', async () => {
    const s = ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${bookingId}/stage-payments`));
    expect(s.rows.map((r: { name: string; paid: boolean; outstandingPaise: number; dueDate: string | null }) => [r.name, r.paid, r.outstandingPaise, r.dueDate])).toEqual([
      ['Plinth', true, 0, '2026-12-01'],
      ['Roof slab', false, 30_000_000, '2026-12-15'],
      ['Finishing', false, 0, null],
    ]);
    expect(s.balanceDuePaise).toBe(30_000_000);
  });

  it('nothing overdue', async () => {
    const b = await booking(w.gstClientId, [['Fictional later stage', 10_000_000]]);
    await demand(b.id, b.stageIds[0]!, '2026-12-20', '2026-12-30');
    const res = await reminder(b.id);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toEqual({ code: 'NOTHING_OVERDUE', message: 'No stage of this booking is overdue, so there is nothing to remind the client about.' });
  });

  it('text names no other client', async () => {
    const r = ok(await reminder(bookingId));
    expect(r.text).not.toContain('Mr Verma');
    expect(r.text).not.toContain(otherBookingNo);
    expect(r.text).not.toContain('Fictional other plinth');
  });

  it('each receivables row names the booking to remind', async () => {
    const rows = ok(await call(w.app, w.accountant, 'GET', '/api/sales/receivables')).clients;
    expect(rows.find((c: { partyId: string }) => c.partyId === w.gstClientId).remindBookingId).toBe(bookingId);
    expect(rows.find((c: { partyId: string }) => c.partyId === w.clientId).remindBookingId).toEqual(expect.any(String));
  });

  it('supervisor 403', async () => {
    expect((await call(w.app, w.supervisor, 'GET', `/api/bookings/${bookingId}/reminder-text`)).statusCode).toBe(403);
  });
});
