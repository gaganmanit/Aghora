import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, bookingStages, units } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

// Pass 9, 4.9: design 9 "Collections" (docs/research/dashboards/pass-09.md), one read for the office.
// The clock is 22 Dec 2026, 10:30 IST.
let w: BillWorld;
let devProjectId: string;
let b1: Awaited<ReturnType<typeof booking>>;
let b2: Awaited<ReturnType<typeof booking>>;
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
async function booking(clientId: string, stages: Array<[string, number]>) {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: clientId,
    bookingDate: '2026-11-01', agreementDate: '2026-11-01', agreementValuePaise: stages.reduce((s, [, a]) => s + a, 0), gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  const rows = await w.db.insert(bookingStages).values(stages.map(([name, amountPaise], i) => ({ bookingId: b!.id, lineNo: i + 1, name, bps: Math.round(10000 / stages.length), amountPaise }))).returning();
  return { id: b!.id, bookingNo: b!.bookingNo, stageIds: rows.map((r) => r.id) };
}
async function demand(id: string, stageId: string, invoiceDate: string, dueDate: string, postIt = true) {
  const { invoiceId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${id}/stages/${stageId}/demand`, { invoiceDate, dueDate, earlyReason: 'Fictional stage done' }), 201);
  if (postIt) await post('sales-invoices', invoiceId);
  return invoiceId as string;
}
async function receive(id: string, date: string, amountPaise: number) {
  const { voucherId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${id}/receipts`, { kind: 'payment', date, cashBankAccountId: w.A['1110'], amountPaise }), 201);
  await post('vouchers', voucherId);
}
const read = (user: Signed, query = '') => call(w.app, user, 'GET', `/api/dashboard/collections${query}`);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T05:00:00Z') });
  w = await billWorld();
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  await w.db.update(parties).set({ phone: '9876543210' }).where(eq(parties.id, w.gstClientId));
  // Client A: plinth paid, roof slab part-paid and late, finishing demanded but not posted, parapet done on site.
  b1 = await booking(w.gstClientId, [['Plinth', 100_000_000], ['Roof slab', 50_000_000], ['Finishing', 50_000_000], ['Parapet', 20_000_000]]);
  await demand(b1.id, b1.stageIds[0]!, '2026-11-25', '2026-12-01');
  await demand(b1.id, b1.stageIds[1]!, '2026-12-08', '2026-12-15');
  await demand(b1.id, b1.stageIds[2]!, '2026-12-21', '2027-01-05', false);
  await receive(b1.id, '2026-12-10', 120_000_000);
  const gupta = await contractor(w, 'Gupta Masonry (fictional)', 'ABCPG1234K');
  const wo = await issuedWorkOrder(w, gupta, 'Frame', { woDate: '2026-12-01', milestones: [{ name: 'Parapet' }] });
  const issued = ok(await call(w.app, w.manager, 'GET', `/api/work-orders/${wo.id}`));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/milestones/${issued.milestones[0].id}/achieve`, { achievedOn: '2026-12-18' }));
  // Client B (no phone): plinth late, slab due today, walls due in January.
  b2 = await booking(w.clientId, [['Plinth', 70_000_000], ['Slab', 40_000_000], ['Walls', 30_000_000]]);
  await demand(b2.id, b2.stageIds[0]!, '2026-11-20', '2026-12-01');
  await demand(b2.id, b2.stageIds[1]!, '2026-12-20', '2026-12-22');
  await demand(b2.id, b2.stageIds[2]!, '2026-12-21', '2027-01-10');
  // A cancelled booking's demand is not chased.
  const b3 = await booking(w.clientId, [['Fictional cancelled plinth', 10_000_000]]);
  await demand(b3.id, b3.stageIds[0]!, '2026-11-20', '2026-12-01');
  await w.db.update(bookings).set({ stage: 'cancelled', cancelledAt: new Date(), cancelReason: 'Fictional cancellation' }).where(eq(bookings.id, b3.id));
  // A development project with units and no RERA account.
  const [p] = await w.db.insert(projects).values({ code: 'P-DEV', name: 'Fictional Greens', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  devProjectId = p!.id;
  await w.db.insert(units).values([
    { projectId: devProjectId, unitNo: 'A-101', unitType: '2BHK', areaSqft: '1000', ratePaise: 500_000_000, createdBy: w.accountant.id },
    { projectId: devProjectId, unitNo: 'A-102', unitType: '2BHK', areaSqft: '1000', ratePaise: 500_000_000, createdBy: w.accountant.id },
  ]);
}, 120_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

describe('collections dashboard', () => {
  it('overdue demands, oldest due first, with what is unpaid', async () => {
    const res = await read(w.accountant);
    const d = ok(res);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(d.asOf).toBe('2026-12-22');
    expect(d.overdue.map((r: { bookingNo: string; name: string; unpaidPaise: number; daysLate: number; phone: string | null }) => [r.bookingNo, r.name, r.unpaidPaise, r.daysLate, r.phone])).toEqual([
      [b2.bookingNo, 'Plinth', 70_000_000, 21, null],
      [b1.bookingNo, 'Roof slab', 30_000_000, 7, '9876543210'],
    ]);
    expect(d.totals).toMatchObject({ overduePaise: 100_000_000, overdueBuyers: 2, dueIn30Paise: 70_000_000, collectedThisMonthPaise: 120_000_000, collectedTdsThisMonthPaise: 0, readyCount: 1, unpostedCount: 1 });
  });

  it('due in 30 days counts a demand due today, not as overdue', async () => {
    const d = ok(await read(w.accountant));
    expect(d.dueSoon.map((r: { name: string; dueDate: string; unpaidPaise: number }) => [r.name, r.dueDate, r.unpaidPaise])).toEqual([
      ['Slab', '2026-12-22', 40_000_000],
      ['Walls', '2027-01-10', 30_000_000],
    ]);
    expect(d.monthDues).toEqual({ duePaise: 260_000_000, paidPaise: 120_000_000 });
  });

  it('collected by month for six months, gross of TDS', async () => {
    const d = ok(await read(w.accountant));
    expect(d.collected.map((m: { month: string }) => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(d.collected[5]).toEqual({ month: '2026-12', paise: 120_000_000, tdsPaise: 0 });
  });

  it('ready to demand comes from the site, demands not yet posted are listed', async () => {
    const d = ok(await read(w.accountant));
    expect(d.ready.map((r: { bookingNo: string; stageName: string; siteDoneOn: string }) => [r.bookingNo, r.stageName, r.siteDoneOn])).toEqual([[b1.bookingNo, 'Parapet', '2026-12-18']]);
    expect(d.unposted).toEqual([expect.objectContaining({ bookingId: b1.id, name: 'Finishing', status: 'draft', totalPaise: 50_000_000 })]);
  });

  it('projects: units, booked, demanded and received; RERA only for development', async () => {
    const d = ok(await read(w.accountant));
    const main = d.projects.find((p: { projectId: string }) => p.projectId === w.projectId);
    expect(main).toMatchObject({ bookedValuePaise: 360_000_000, receivedPaise: 120_000_000, rera: null });
    expect(main.demandedPaise).toBe(100_000_000 + 50_000_000 + 70_000_000 + 40_000_000 + 30_000_000);
    const dev = d.projects.find((p: { projectId: string }) => p.projectId === devProjectId);
    expect(dev).toMatchObject({ units: { sold: 0, booked: 0, held: 0, available: 2 }, bookedValuePaise: 0, rera: { configured: false } });
    expect(d.aging).toEqual(expect.objectContaining({ totalPaise: expect.any(Number), advancePaise: expect.any(Number), unappliedPaise: expect.any(Number) }));
  });

  it('a project filter narrows every list', async () => {
    const d = ok(await read(w.accountant, `?projectId=${devProjectId}`));
    expect(d.hasBookings).toBe(false);
    expect(d.overdue).toEqual([]);
    expect(d.ready).toEqual([]);
    expect(d.projects.map((p: { projectId: string }) => p.projectId)).toEqual([devProjectId]);
  });

  it('owner and accountant may raise demands; the manager reads; a supervisor is refused', async () => {
    expect(ok(await read(w.owner)).canDemand).toBe(true);
    expect(ok(await read(w.accountant)).canDemand).toBe(true);
    const m = ok(await read(w.manager));
    expect(m.canDemand).toBe(false);
    expect(m.overdue).toHaveLength(2);
    const s = await read(w.supervisor);
    expect(s.statusCode).toBe(403);
    expect(s.body).not.toContain('Roof slab');
    expect((await read(w.accountant, '?projectId=nope')).statusCode).toBe(400);
  });
});
