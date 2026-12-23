import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../db/schema/documents.js';
import { projects } from '../db/schema/masters.js';
import { bookingExtras, bookings, bookingStages, units } from '../db/schema/sales.js';
import { handovers } from '../db/schema/quality.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 9 review C-1 and I-2: the handover dues gate counts every stage or extra not yet received,
// including a demand raised and still in approval, and it refuses when it cannot tell which
// booking the handover is for instead of assuming nothing is owed.
let w: BillWorld;
let bank: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => call(w.app, user, method, url, body);
async function approve(path: string, id: string) {
  if (path === 'vouchers') await attachReceipt(w, id);
  ok(await go(w.accountant, 'POST', `/api/${path}/${id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/${path}/${id}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/${path}/${id}/approve`, {}));
}
async function newProject(code: string, type: 'turnkey' | 'development') {
  const [p] = await w.db.insert(projects).values({ code, name: `Fictional ${code}`, type, siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  return p!.id;
}
async function newBooking(projectId: string, valuePaise: number, unitId: string | null = null) {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: unitId ? 'unit' : 'turnkey', projectId, unitId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: valuePaise, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  if (unitId) await w.db.update(units).set({ status: 'booked', bookingId: b!.id }).where(eq(units.id, unitId));
  return b!.id;
}
async function stagesOf(bookingId: string, rows: Array<{ name: string; bps: number; amountPaise: number }>) {
  const out = await w.db.insert(bookingStages).values(rows.map((r, i) => ({ bookingId, lineNo: i + 1, ...r }))).returning();
  return new Map(out.map((r) => [r.name, r.id]));
}
async function demand(bookingId: string, stageId: string, date: string) {
  const { invoiceId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageId}/demand`, { invoiceDate: date, earlyReason: 'Fictional stage done' }), 201);
  return invoiceId as string;
}
async function receive(bookingId: string, amountPaise: number, date: string) {
  const { voucherId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date, cashBankAccountId: bank, amountPaise }), 201);
  await approve('vouchers', voucherId);
}
async function preparedHandover(projectId: string, unit: string, by: Signed = w.manager2) {
  const h = ok(await go(by, 'POST', '/api/handovers', { projectId, unit, handoverDate: '2026-12-22', receivedBy: 'Mr A. Verma (fictional)', dlpMonths: 12, checklist: [] }), 201);
  ok(await go(by, 'POST', `/api/handovers/${h.id}/submit`, {}));
  return h.id as string;
}

beforeAll(async () => {
  w = await billWorld();
  const accounts = ok(await go(w.owner, 'GET', '/api/accounts'));
  bank = ok(await call(w.app, w.owner, 'POST', '/api/accounts', { code: '1121', name: 'Fictional SBI current', parentId: accounts.find((a: { code: string }) => a.code === '1120').id, isCashBank: true }), 201).id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('C-1: a demand raised but not approved is still owed', () => {
  it('the last stage demanded as a draft keeps the gate shut', async () => {
    const projectId = await newProject('P-C1', 'turnkey');
    const bookingId = await newBooking(projectId, 400_000_000);
    const stage = await stagesOf(bookingId, [
      { name: 'Structure', bps: 9000, amountPaise: 360_000_000 },
      { name: 'Handover', bps: 1000, amountPaise: 40_000_000 },
    ]);
    await approve('sales-invoices', await demand(bookingId, stage.get('Structure')!, '2026-12-10'));
    await receive(bookingId, 360_000_000, '2026-12-10');
    // Handover day: the accountant raises the last demand; it stays a draft.
    await demand(bookingId, stage.get('Handover')!, '2026-12-22');

    const id = await preparedHandover(projectId, 'Main house');
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${id}`));
    expect(detail.clientBalance).toMatchObject({ bookingId, demandedPaise: 360_000_000, receivedPaise: 360_000_000, duePaise: 0, notDemandedPaise: 40_000_000, inApprovalPaise: 40_000_000 });
    const res = await go(w.manager, 'POST', `/api/handovers/${id}/approve`, {});
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('HANDOVER_DUES_OWNER');
    const [h] = await w.db.select().from(handovers).where(eq(handovers.id, id));
    expect(h!.status).toBe('submitted');
  });

  it('an agreed extra whose demand is still a draft is owed', async () => {
    const projectId = await newProject('P-C1X', 'turnkey');
    const bookingId = await newBooking(projectId, 100_000_000);
    const stage = await stagesOf(bookingId, [{ name: 'All work', bps: 10000, amountPaise: 100_000_000 }]);
    await approve('sales-invoices', await demand(bookingId, stage.get('All work')!, '2026-12-10'));
    await receive(bookingId, 100_000_000, '2026-12-10');
    const [x] = await w.db.insert(bookingExtras).values({ bookingId, extraNo: 1, description: 'Fictional extra balcony grill', amountPaise: 5_000_000, status: 'agreed', agreedAt: new Date(), agreedBy: w.owner.id, agreedNote: 'Client agreed (fictional)', createdBy: w.accountant.id }).returning();
    ok(await go(w.accountant, 'POST', `/api/booking-extras/${x!.id}/demand`, { invoiceDate: '2026-12-21' }), 201);
    const id = await preparedHandover(projectId, 'Main house');
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${id}`));
    expect(detail.clientBalance).toMatchObject({ duePaise: 0, notDemandedPaise: 5_000_000, inApprovalPaise: 5_000_000 });
    const res = await go(w.manager, 'POST', `/api/handovers/${id}/approve`, {});
    expect(res.json().code).toBe('HANDOVER_DUES_OWNER');
  });
});

describe('I-2: a handover that matches no single booking is refused, not waved through', () => {
  let projectId: string;
  let bookingId: string;
  let handoverId: string;

  beforeAll(async () => {
    projectId = await newProject('P-I2', 'development');
    const [u] = await w.db.insert(units).values({ projectId, unitNo: 'B-203', unitType: '2BHK', areaSqft: '1000', ratePaise: 6_000_000_000, createdBy: w.owner.id } as never).returning({ id: units.id });
    bookingId = await newBooking(projectId, 60_000_000, u!.id);
    await stagesOf(bookingId, [{ name: 'Possession', bps: 10000, amountPaise: 60_000_000 }]);
    handoverId = await preparedHandover(projectId, 'B 203 (2BHK)');
  });

  it('shows the bookings to choose from and refuses the manager and the owner', async () => {
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${handoverId}`));
    expect(detail.clientBalance).toBeNull();
    expect(detail.bookingChoices).toEqual([expect.objectContaining({ id: bookingId, unitNo: 'B-203' })]);
    for (const who of [w.manager, w.owner]) {
      const res = await go(who, 'POST', `/api/handovers/${handoverId}/approve`, {});
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().code).toBe('HANDOVER_BOOKING_UNCLEAR');
    }
  });

  it('once the office picks the booking, the money due needs the owner', async () => {
    const wrong = await go(w.manager, 'PUT', `/api/handovers/${handoverId}/booking`, { bookingId: randomUUID() });
    expect(wrong.statusCode).toBe(422);
    const picked = ok(await go(w.manager, 'PUT', `/api/handovers/${handoverId}/booking`, { bookingId }));
    expect(picked.clientBalance).toMatchObject({ bookingId, notDemandedPaise: 60_000_000 });
    expect(picked.bookingChoices).toEqual([]);
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, handoverId));
    expect(audits.some((a) => a.action === 'link_booking')).toBe(true);
    const res = await go(w.manager, 'POST', `/api/handovers/${handoverId}/approve`, {});
    expect(res.json().code).toBe('HANDOVER_DUES_OWNER');
  });

  it('a supervisor cannot pick the booking', async () => {
    const res = await go(w.supervisor, 'PUT', `/api/handovers/${handoverId}/booking`, { bookingId });
    expect(res.statusCode).toBe(403);
  });

  it('two live bookings without a unit are unclear too', async () => {
    const p = await newProject('P-I2B', 'turnkey');
    await newBooking(p, 10_000_000);
    await newBooking(p, 20_000_000);
    const id = await preparedHandover(p, 'Main house');
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${id}`));
    expect(detail.clientBalance).toBeNull();
    expect(detail.bookingChoices).toHaveLength(2);
    const res = await go(w.manager, 'POST', `/api/handovers/${id}/approve`, {});
    expect(res.json().code).toBe('HANDOVER_BOOKING_UNCLEAR');
  });

  it('a project with no live booking issues as before', async () => {
    const p = await newProject('P-I2C', 'turnkey');
    const id = await preparedHandover(p, 'Main house');
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${id}`));
    expect(detail.clientBalance).toBeNull();
    expect(detail.bookingChoices).toEqual([]);
    const issued = ok(await go(w.manager, 'POST', `/api/handovers/${id}/approve`, {}));
    expect(issued.status).toBe('posted');
  });
});
