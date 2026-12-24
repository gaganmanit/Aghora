import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../db/schema/documents.js';
import { projects } from '../db/schema/masters.js';
import { bookings, bookingStages, units } from '../db/schema/sales.js';
import { handovers } from '../db/schema/quality.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 9 re-review N-1 and N-2: the booking a handover is read against cannot be moved by a manager
// to a booking that owes nothing, and a change of unit never keeps a link or a "no booking" made
// for the old unit. Either would let a manager issue a handover with money owed and no owner tick.
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const refused = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) => call(w.app, user, method, url, body);

async function newProject(code: string, type: 'turnkey' | 'development') {
  const [p] = await w.db.insert(projects).values({ code, name: `Fictional ${code}`, type, siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  return p!.id;
}
/** A live booking; with `owedPaise` one stage of that amount is agreed and not yet demanded. */
async function newBooking(projectId: string, unitNo: string | null, owedPaise = 0) {
  let unitId: string | null = null;
  if (unitNo) {
    const [u] = await w.db.insert(units).values({ projectId, unitNo, unitType: '2BHK', areaSqft: '1000', ratePaise: 6_000_000_000, createdBy: w.owner.id } as never).returning({ id: units.id });
    unitId = u!.id;
  }
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/N1/' + randomUUID().slice(0, 8), kind: unitId ? 'unit' : 'turnkey', projectId, unitId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: Math.max(owedPaise, 1), gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  if (unitId) await w.db.update(units).set({ status: 'booked', bookingId: b!.id }).where(eq(units.id, unitId));
  if (owedPaise > 0) await w.db.insert(bookingStages).values({ bookingId: b!.id, lineNo: 1, name: 'Possession', bps: 10000, amountPaise: owedPaise });
  return b!.id;
}
async function draftHandover(projectId: string, unit: string, by: Signed = w.manager2) {
  const h = ok(await go(by, 'POST', '/api/handovers', { projectId, unit, handoverDate: '2026-12-22', receivedBy: 'Mr A. Verma (fictional)', dlpMonths: 12, checklist: [] }), 201);
  return h.id as string;
}
async function preparedHandover(projectId: string, unit: string) {
  const id = await draftHandover(projectId, unit);
  ok(await go(w.manager2, 'POST', `/api/handovers/${id}/submit`, {}));
  return id;
}
const lastAudit = async (id: string, action: string) =>
  (await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, id), eq(auditLog.action, action))).orderBy(desc(auditLog.id)).limit(1))[0];

beforeAll(async () => {
  w = await billWorld();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('N-1: who may link a handover to a booking', () => {
  let projectId: string;
  let b203: string;
  let b101: string;
  beforeAll(async () => {
    projectId = await newProject('P-N1', 'development');
    b203 = await newBooking(projectId, 'B-203', 60_000_000);
    b101 = await newBooking(projectId, 'B-101');
  });

  it('probe A: a manager cannot move an exact match to a paid booking, so the issue still needs the owner', async () => {
    const id = await preparedHandover(projectId, 'B-203');
    const before = ok(await go(w.manager, 'GET', `/api/handovers/${id}`));
    expect(before.clientBalance).toMatchObject({ bookingId: b203, notDemandedPaise: 60_000_000 });
    refused(await go(w.manager, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b101 }), 403, 'HANDOVER_LINK_OWNER');
    // Not even to the booking it already matches: a clear handover needs no link from a manager.
    refused(await go(w.manager, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b203 }), 403, 'HANDOVER_LINK_OWNER');
    refused(await go(w.manager, 'POST', `/api/handovers/${id}/approve`, {}), 409, 'HANDOVER_DUES_OWNER');
    const [h] = await w.db.select().from(handovers).where(eq(handovers.id, id));
    expect(h).toMatchObject({ status: 'submitted', bookingId: null });
  });

  it('on an unclear handover a manager may pick the booking of the same unit, never another unit', async () => {
    const id = await preparedHandover(projectId, 'B 203 (2BHK)');
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${id}`));
    expect(detail.bookingChoices).toHaveLength(2);
    expect(detail.bookingChoices).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: b101, unitNo: 'B-101', managerMay: false, linkedTo: null }),
      expect.objectContaining({ id: b203, unitNo: 'B-203', managerMay: true, linkedTo: null }),
    ]));
    refused(await go(w.manager, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b101 }), 403, 'HANDOVER_LINK_OWNER');
    const linked = ok(await go(w.manager, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b203 }));
    expect(linked.clientBalance).toMatchObject({ bookingId: b203, notDemandedPaise: 60_000_000 });
    const audit = await lastAudit(id, 'link_booking');
    expect(audit).toMatchObject({ before: { bookingId: null, noBookingReason: null }, after: { bookingId: b203, noBookingReason: null } });
    refused(await go(w.manager, 'POST', `/api/handovers/${id}/approve`, {}), 409, 'HANDOVER_DUES_OWNER');
  });

  it('a booking linked to another live handover is refused, for the owner too', async () => {
    const id = await preparedHandover(projectId, 'Tower B 203');
    const detail = ok(await go(w.owner, 'GET', `/api/handovers/${id}`));
    expect(detail.bookingChoices.find((c: { id: string }) => c.id === b203)).toMatchObject({ linkedTo: 'B 203 (2BHK)' });
    for (const who of [w.manager, w.owner]) refused(await go(who, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b203 }), 409, 'HANDOVER_BOOKING_TAKEN');
    // Once that handover is cancelled the booking is free again.
    await w.db.update(handovers).set({ status: 'cancelled' }).where(eq(handovers.unit, 'B 203 (2BHK)'));
    ok(await go(w.owner, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b203 }));
  });

  it('the owner may link any live booking, audited with what it was before', async () => {
    const id = await preparedHandover(projectId, 'Clubhouse');
    ok(await go(w.owner, 'PUT', `/api/handovers/${id}/booking`, { noBookingReason: 'Common clubhouse, no buyer (fictional)' }));
    ok(await go(w.owner, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b101 }));
    expect(await lastAudit(id, 'link_booking')).toMatchObject({
      before: { bookingId: null, noBookingReason: 'Common clubhouse, no buyer (fictional)' },
      after: { bookingId: b101, noBookingReason: null },
    });
  });

  it('two live bookings with no unit: a manager may pick either', async () => {
    const p = await newProject('P-N1B', 'turnkey');
    const one = await newBooking(p, null, 10_000_000);
    await newBooking(p, null);
    const id = await preparedHandover(p, 'Main house');
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${id}`));
    expect(detail.bookingChoices.every((c: { managerMay: boolean }) => c.managerMay)).toBe(true);
    const linked = ok(await go(w.manager, 'PUT', `/api/handovers/${id}/booking`, { bookingId: one }));
    expect(linked.clientBalance).toMatchObject({ bookingId: one, notDemandedPaise: 10_000_000 });
  });
});

describe('N-2: a change of unit clears the link, the "no booking" and the dues tick', () => {
  let projectId: string;
  let b203: string;
  beforeAll(async () => {
    projectId = await newProject('P-N2', 'development');
    b203 = await newBooking(projectId, 'B-203', 60_000_000);
  });

  it('probe B: "no booking" for the clubhouse does not follow the handover to B-203', async () => {
    const id = await draftHandover(projectId, 'Clubhouse');
    ok(await go(w.owner, 'PUT', `/api/handovers/${id}/booking`, { noBookingReason: 'Common clubhouse, no buyer (fictional)' }));
    const moved = ok(await go(w.manager2, 'PATCH', `/api/handovers/${id}`, { unit: 'B-203' }));
    expect(moved).toMatchObject({ noBookingReason: null, bookingId: null });
    expect(moved.clientBalance).toMatchObject({ bookingId: b203, notDemandedPaise: 60_000_000 });
    expect(await lastAudit(id, 'clear_booking')).toMatchObject({
      before: { unit: 'Clubhouse', bookingId: null, noBookingReason: 'Common clubhouse, no buyer (fictional)', duesAckPaise: null },
      after: { unit: 'B-203', bookingId: null, noBookingReason: null, duesAckPaise: null },
    });
    ok(await go(w.manager2, 'POST', `/api/handovers/${id}/submit`, {}));
    refused(await go(w.manager, 'POST', `/api/handovers/${id}/approve`, {}), 409, 'HANDOVER_DUES_OWNER');
  });

  it('a link and a dues tick made for the old unit are cleared too', async () => {
    const id = await draftHandover(projectId, 'Block B flat 203');
    ok(await go(w.owner, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b203 }));
    await w.db.update(handovers).set({ duesAckPaise: 60_000_000, duesAckNote: 'Fictional tick', duesAckBy: w.owner.id }).where(eq(handovers.id, id));
    ok(await go(w.manager2, 'PATCH', `/api/handovers/${id}`, { unit: 'Clubhouse' }));
    const [h] = await w.db.select().from(handovers).where(eq(handovers.id, id));
    expect(h).toMatchObject({ bookingId: null, noBookingReason: null, duesAckPaise: null, duesAckNote: null, duesAckBy: null });
    // The gate runs again on approve: the clubhouse matches no booking, so nobody issues it yet.
    ok(await go(w.manager2, 'POST', `/api/handovers/${id}/submit`, {}));
    for (const who of [w.manager, w.owner]) refused(await go(who, 'POST', `/api/handovers/${id}/approve`, {}), 409, 'HANDOVER_BOOKING_UNCLEAR');
  });

  it('an edit that keeps the unit keeps the link', async () => {
    const id = await draftHandover(projectId, 'Flat 203 in B');
    ok(await go(w.owner, 'PUT', `/api/handovers/${id}/booking`, { bookingId: b203 }));
    ok(await go(w.manager2, 'PATCH', `/api/handovers/${id}`, { unit: 'Flat 203 in B', receivedBy: 'Mrs B. Verma (fictional)' }));
    const [h] = await w.db.select().from(handovers).where(eq(handovers.id, id));
    expect(h!.bookingId).toBe(b203);
  });
});
