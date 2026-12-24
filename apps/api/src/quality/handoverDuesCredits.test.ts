import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signedBooking } from '../sales/signedBookingFixture.js';
import { billWorld, call, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';
import { clientBalanceOfBooking } from './handovers.js';

// Pass 10, 4.12: what the client owes at handover takes in Group 2's agreed credits (2.2).
let w: BillWorld;
let booking: Awaited<ReturnType<typeof signedBooking>>;
let handoverId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
function send(app: FastifyInstance, user: Signed, url: string, fields: Record<string, string>, file: { filename: string; content: Buffer }) {
  const body = multipart(fields, file);
  return app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${user.token}`, ...body.headers }, payload: body.payload });
}
const balance = async () => ok(await call(w.app, w.manager, 'GET', `/api/handovers/${handoverId}`)).clientBalance;

beforeAll(async () => {
  w = await billWorld();
  booking = await signedBooking(w);
  handoverId = ok(await call(w.app, w.manager, 'POST', '/api/handovers', { projectId: booking.projectId, unit: 'Villa', handoverDate: '2026-12-20', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, checklist: [] }), 201).id;
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('agreed credits at handover', () => {
  it('agreed credit lowers what is owed at handover', async () => {
    const before = await balance();
    expect(before.bookingId).toBe(booking.id);
    const change = ok(await send(w.app, w.manager, '/api/dms/documents', { meta: JSON.stringify({ title: 'Signed change (fictional)', category: 'project', projectId: booking.projectId }) }, { filename: 'c.pdf', content: SAMPLE.pdf }), 201).id;
    const credit = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${booking.id}/credits`, { description: 'Teak doors replaced by flush doors (fictional)', amountPaise: 3_000_000 }), 201);
    ok(await call(w.app, w.manager, 'POST', `/api/booking-credits/${credit.id}/agree`, { agreedDocumentId: change }));
    const after = await balance();
    expect(before.notDemandedPaise - after.notDemandedPaise).toBe(3_540_000);
    expect(after.creditsWaitingPaise).toBe(3_540_000);
    expect(after.duePaise).toBe(before.duePaise);
    expect(await clientBalanceOfBooking(w.db, booking.id)).toEqual(after);
  });
});

describe('still on hire at handover', () => {
  it('the handover lists hires with no off-hire date, without a rate', async () => {
    ok(await call(w.app, w.manager, 'POST', '/api/equipment-hires', { projectId: booking.projectId, partyId: w.vendorId, description: 'Scaffolding (fictional)', qty: '40', ratePaise: 5_000, ratePer: 'day', onHire: '2026-11-01', expectedOffHire: '2026-12-01' }), 201);
    const office = ok(await call(w.app, w.manager, 'GET', `/api/handovers/${handoverId}`));
    expect(office.openHires).toEqual([expect.objectContaining({ description: 'Scaffolding (fictional)', daysOver: expect.any(Number) })]);
    expect(JSON.stringify(office.openHires)).not.toMatch(/Paise|rate/i);
  });
});
