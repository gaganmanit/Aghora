import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { projects } from '../db/schema/masters.js';
import { stockMovements } from '../db/schema/procurement.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { clientBalanceOfBooking } from '../quality/handovers.js';
import { signedBooking } from '../sales/signedBookingFixture.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor, verifiedMeasurement } from '../test/workOrders.js';
import { handoverReadiness, type ReadinessGate, type ReadinessRead } from './handoverReadiness.js';

// One gate can be made to fail, to show that it reads Cannot check and the others still load.
const failing = vi.hoisted(() => ({ siteCleared: false }));
vi.mock('../masters/projectClose.js', async (orig) => {
  const real = await orig<typeof import('../masters/projectClose.js')>();
  return {
    ...real,
    projectCloseCheck: async (...args: Parameters<typeof real.projectCloseCheck>) => {
      if (failing.siteCleared) throw new Error('forced failure (test)');
      return real.projectCloseCheck(...args);
    },
  };
});

// Pass 10, 4.11: design 10, Handover readiness (docs/research/dashboards/pass-10.md), one test per
// check before release in the research.
let w: BillWorld;
let bank: string;
let fresh: Awaited<ReturnType<typeof signedBooking>>;
let b1: string;
let b2: string;
let devBooking: string;
let devHandover: string;
let draftHandover: string;
let woId: string;
const TODAY = '2026-12-24';
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const go = (user: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, user, method, url, body);
async function approve(path: string, id: string) {
  if (path === 'vouchers') await attachReceipt(w, id);
  ok(await go(w.accountant, 'POST', `/api/${path}/${id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/${path}/${id}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/${path}/${id}/approve`, {}));
}
async function insertBooking(projectId: string, no: string, stages: Array<[string, number]>) {
  const value = stages.reduce((s, [, p]) => s + p, 0);
  const [b] = await w.db.insert(bookings).values({
    bookingNo: `BK/FIX/${no}-${randomUUID().slice(0, 4)}`, kind: 'turnkey', projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-04-01', agreementDate: '2026-04-01', agreementValuePaise: value, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  const rows = await w.db.insert(bookingStages).values(stages.map(([name, amountPaise], i) => ({ bookingId: b!.id, lineNo: i + 1, name, bps: Math.round((amountPaise * 10_000) / value), amountPaise }))).returning();
  return { id: b!.id, stages: new Map(rows.map((r) => [r.name, r.id])) };
}
const read = (projectId: string | undefined, user: Signed = w.owner, today = TODAY) =>
  w.db.transaction((tx) => handoverReadiness(tx, { projectId, today, user: { id: user.id, role: user.role, projectIds: [] } }));
const house = (r: ReadinessRead, bookingId: string) => r.projects.flatMap((p) => p.houses).find((h) => h.bookingId === bookingId)!;
const gate = (gates: ReadinessGate[], id: string) => gates.find((g) => g.id === id)!;
const projectOf = (r: ReadinessRead, projectId: string) => r.projects.find((p) => p.projectId === projectId)!;

beforeAll(async () => {
  w = await billWorld();
  const accounts = ok(await go(w.owner, 'GET', '/api/accounts'));
  bank = ok(await go(w.owner, 'POST', '/api/accounts', { code: '1121', name: 'Fictional SBI current', parentId: accounts.find((a: { code: string }) => a.code === '1120').id, isCashBank: true }), 201).id;

  // A house with nothing recorded on its own new project.
  fresh = await signedBooking(w);

  // Two houses on P-1. The first: Plinth demanded, posted and part-paid; Slab demanded, still in approval.
  const one = await insertBooking(w.projectId, 'ONE', [['Plinth', 120_000_000], ['Slab', 240_000_000], ['Handover', 40_000_000]]);
  b1 = one.id;
  b2 = (await insertBooking(w.projectId, 'TWO', [['Plinth', 50_000_000], ['Handover', 50_000_000]])).id;
  const plinth = ok(await go(w.accountant, 'POST', `/api/bookings/${b1}/stages/${one.stages.get('Plinth')}/demand`, { invoiceDate: '2026-12-01', earlyReason: 'Fictional stage done' }), 201);
  await approve('sales-invoices', plinth.invoiceId);
  const paid = ok(await go(w.accountant, 'POST', `/api/bookings/${b1}/receipts`, { kind: 'payment', date: '2026-12-05', cashBankAccountId: bank, amountPaise: 50_000_000 }), 201);
  await approve('vouchers', paid.voucherId);
  ok(await go(w.accountant, 'POST', `/api/bookings/${b1}/stages/${one.stages.get('Slab')}/demand`, { invoiceDate: '2026-12-20', earlyReason: 'Fictional stage done' }), 201);

  // A work order on P-1, closed by the owner with ₹30,000 of its advance not recovered.
  const verma = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
  const card = ok(await go(w.accountant, 'POST', '/api/rate-cards', {
    contractorId: verma, title: 'Fictional rates', validFrom: '2026-11-01',
    items: [{ description: 'Fictional RCC labour', uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0 }],
  }), 201);
  const created = ok(await go(w.accountant, 'POST', '/api/work-orders', {
    contractorId: verma, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Fictional RCC frame', woDate: '2026-12-01',
    retentionBps: 500, advancePaise: 10_000_000, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0].id, qty: '200' }],
  }), 201);
  ok(await go(w.accountant, 'POST', `/api/work-orders/${created.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/work-orders/${created.id}/verify`, {}));
  const issued = ok(await go(w.owner, 'POST', `/api/work-orders/${created.id}/approve`, {}));
  woId = created.id;
  const adv = ok(await go(w.accountant, 'POST', `/api/work-orders/${woId}/pay-advance`, { date: '2026-12-10', cashBankAccountId: w.A['1110'] }), 201);
  await approve('vouchers', adv.id);
  await verifiedMeasurement(w, { id: woId, itemId: issued.items[0].id }, '2026-12-12', '100');
  const ra = ok(await go(w.accountant, 'POST', '/api/ra-bills', { workOrderId: woId, billDate: '2026-12-15', deductions: [], advanceRecoveryPaise: 7_000_000 }), 201);
  await approve('ra-bills', ra.id);
  ok(await go(w.owner, 'POST', `/api/work-orders/${woId}/close`, { reason: 'Frame finished and measured (fictional)', acknowledgePaise: 3_000_000 }));

  // Ten bags received and ten given back out: nothing left in stock.
  const cement = ok(await go(w.accountant, 'POST', '/api/items', { code: 'CEM-R', name: 'Fictional cement returned', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  await w.db.insert(stockMovements).values([
    { projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '10', unitCostPaise: 38_000, valuePaise: 380_000, sourceType: 'test', createdBy: w.owner.id },
    { projectId: w.projectId, itemId: cement, date: '2026-12-02', type: 'ADJUSTMENT', qty: '-10', unitCostPaise: 38_000, valuePaise: -380_000, sourceType: 'test', createdBy: w.owner.id },
  ]);

  // A development flat, handed over on 10 Jan 2026 with 60 months, and a defect ticket past its date.
  const [dev] = await w.db.insert(projects).values({ code: 'DEV-9', name: 'Fictional Towers', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  devBooking = (await insertBooking(dev!.id, 'DEV', [['Handover', 100_000_000]])).id;
  const h = ok(await go(w.manager, 'POST', '/api/handovers', { projectId: dev!.id, unit: 'Flat 101', handoverDate: '2026-01-10', receivedBy: 'Mr B. Rao (fictional)', dlpMonths: 60, checklist: [] }), 201);
  ok(await go(w.manager, 'POST', `/api/handovers/${h.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/handovers/${h.id}/approve`, { acknowledgeDuesPaise: 100_000_000, note: 'Client pays on registry (fictional)' }));
  devHandover = h.id;
  ok(await go(w.manager, 'POST', '/api/dlp-tickets', {
    projectId: dev!.id, handoverId: devHandover, reportedOn: '2026-02-01', reportedBy: 'Mr B. Rao (fictional)',
    description: 'Seepage under the kitchen sink (fictional)', category: 'plumbing', severity: 'major', dueDate: '2026-03-01',
  }), 201);
}, 240_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('handover readiness', () => {
  it('nothing recorded is never Done', async () => {
    const r = await read(fresh.projectId);
    const h = house(r, fresh.id);
    const p = projectOf(r, fresh.projectId);
    for (const g of [...h.gates, ...p.gates]) expect(g.state, `${g.id}: ${g.detail}`).not.toBe('done');
    expect(gate(h.gates, 'site_work')).toMatchObject({ state: 'cannot', detail: 'Cannot check: nothing recorded' });
    expect(gate(p.gates, 'contractors')).toMatchObject({ state: 'cannot', detail: 'No work orders on this project' });
    expect(gate(h.gates, 'handover')).toMatchObject({ state: 'not_started', stateText: 'Not yet' });
    expect(h.promisedOn).toBe('2027-06-30');
    expect(h.openChecks).toBe(6);
  });

  it('snag opened after the certificate draft', async () => {
    draftHandover = ok(await go(w.manager, 'POST', '/api/handovers', { projectId: fresh.projectId, unit: 'Villa', handoverDate: '2026-12-30', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, checklist: [] }), 201).id;
    ok(await go(w.owner, 'POST', '/api/snags', {
      projectId: fresh.projectId, unit: 'Villa', location: 'Kitchen', description: 'Tile hollow near the sink (fictional)', category: 'tiling', severity: 'minor', assigneeType: 'user', assigneeUserId: w.manager.id, dueDate: '2026-12-20',
    }), 201);
    const h = house(await read(fresh.projectId), fresh.id);
    expect(gate(h.gates, 'handover')).toMatchObject({ state: 'open', stateText: 'Draft' });
    expect(gate(h.gates, 'snags')).toMatchObject({ state: 'open', count: 1, detail: '1 open, 1 overdue (oldest 4 days)' });
  });

  it('cancelled handover', async () => {
    ok(await go(w.manager, 'POST', `/api/handovers/${draftHandover}/discard`, { comment: 'Wrong date (fictional)' }));
    const h = house(await read(fresh.projectId), fresh.id);
    expect(gate(h.gates, 'handover')).toMatchObject({ state: 'not_started', stateText: 'Not yet' });
    expect(gate(h.gates, 'snags').detail).toContain('1 open');
    expect(gate(h.gates, 'snags').note).toBe('No unit on the booking: every snag on the project counts.');
  });

  it('part-paid, unposted and early money', async () => {
    const h = house(await read(w.projectId), b1);
    const balance = await clientBalanceOfBooking(w.db, b1);
    const money = gate(h.gates, 'client_money');
    expect(money).toMatchObject({ state: 'open', amountPaise: balance.duePaise + balance.notDemandedPaise });
    expect(balance).toMatchObject({ duePaise: 70_000_000, inApprovalPaise: 240_000_000, notDemandedPaise: 280_000_000 });
    expect(money.detail).toBe('Due now ₹7,00,000; not demanded ₹28,00,000 (₹24,00,000 in approval). Final account: not signed');
  });

  it('closed order with advance left', async () => {
    const p = projectOf(await read(w.projectId), w.projectId);
    const c = gate(p.gates, 'contractors');
    expect(c.state).toBe('open');
    expect(c.detail).toContain('advance left ₹30,000');
    expect(c.lines).toEqual(expect.arrayContaining([expect.objectContaining({ link: `/work-orders/${woId}` })]));
  });

  it('returned stock that nets to zero', async () => {
    const p = projectOf(await read(w.projectId), w.projectId);
    expect(gate(p.gates, 'site_cleared').detail).not.toContain('in stock');
  });

  it('two units on one project', async () => {
    const r = await read(w.projectId);
    expect(r.projects).toHaveLength(1);
    const p = projectOf(r, w.projectId);
    expect(p.houses.map((h) => h.bookingId).sort()).toEqual([b1, b2].sort());
    expect(p.gates.map((g) => g.id)).toEqual(['contractors', 'site_cleared']);
    expect(p.gates.every((g) => g.projectLevel)).toBe(true);
    expect(p.houseCount).toBe(2);
    for (const h of p.houses) expect(h.gates.map((g) => g.id)).toEqual(['site_work', 'snags', 'client_money', 'papers', 'handover', 'after_handover']);
  });

  it('development unit with sixty months', async () => {
    const h = house(await read(undefined), devBooking);
    expect(h.handover).toMatchObject({ id: devHandover, status: 'posted', dlpMonths: 60 });
    expect(h.handover!.dlpEndsOn.startsWith('2031-01')).toBe(true);
    const after = gate(h.gates, 'after_handover');
    const days = Math.round((Date.parse(h.handover!.dlpEndsOn) - Date.parse(TODAY)) / 86_400_000);
    expect(after.detail).toContain(`Defect period: ${days} days left`);
  });

  it('defect period ending today is still inside, yesterday is over', async () => {
    const ends = house(await read(undefined), devBooking).handover!.dlpEndsOn;
    const next = new Date(Date.parse(`${ends}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const today = gate(house(await read(undefined, w.owner, ends), devBooking).gates, 'after_handover');
    expect(today.detail).toContain('Defect period: 0 days left');
    const over = gate(house(await read(undefined, w.owner, next), devBooking).gates, 'after_handover');
    expect(over.detail).toContain('Defect period over');
  });

  it('overdue ticket', async () => {
    const r = await read(undefined);
    const after = gate(house(r, devBooking).gates, 'after_handover');
    expect(after).toMatchObject({ state: 'open' });
    expect(after.detail).toContain('1 ticket open, 1 overdue');
    expect(r.doFirst.some((d) => d.label.includes('Seepage under the kitchen sink') && d.daysLate > 0)).toBe(true);
    expect(r.afterHandover).toEqual([expect.objectContaining({ bookingId: devBooking, open: 1, overdue: 1 })]);
  });

  it("each role's body", async () => {
    const owner = ok(await go(w.owner, 'GET', `/api/dashboard/handover-readiness?projectId=${w.projectId}`));
    expect(owner.canAct).toBe(true);
    expect(JSON.stringify(owner)).toContain('"actions":[{');
    const res = await go(w.manager, 'GET', `/api/dashboard/handover-readiness?projectId=${w.projectId}`);
    expect(res.headers['cache-control']).toBe('no-store');
    const manager = ok(res);
    expect(manager.canAct).toBe(false);
    const gates: ReadinessGate[] = manager.projects.flatMap((p: ReadinessRead['projects'][number]) => [...p.gates, ...p.houses.flatMap((h) => h.gates)]);
    expect(gates.every((g) => g.actions.length === 0)).toBe(true);
    expect(gate(gates, 'client_money').amountPaise).toBe(gate(owner.projects[0].houses.flatMap((h: { gates: ReadinessGate[] }) => h.gates), 'client_money').amountPaise);
    ok(await go(w.accountant, 'GET', '/api/dashboard/handover-readiness'));
    const sup = await go(w.supervisor, 'GET', '/api/dashboard/handover-readiness');
    expect(sup.statusCode).toBe(403);
    expect(sup.body).not.toContain('Paise');
    expect((await go(w.owner, 'GET', '/api/dashboard/handover-readiness?projectId=nope')).statusCode).toBe(400);
  });

  it('one gate forced to fail', async () => {
    failing.siteCleared = true;
    try {
      const p = projectOf(await read(w.projectId), w.projectId);
      expect(gate(p.gates, 'site_cleared')).toMatchObject({ state: 'cannot', stateText: 'Cannot check' });
      expect(gate(p.gates, 'contractors').state).toBe('open');
      expect(gate(p.houses[0]!.gates, 'client_money').state).toBe('open');
    } finally {
      failing.siteCleared = false;
    }
  });

  it('dates ahead and no houses', async () => {
    const r = await read(undefined);
    expect(r.datesAhead.map((d) => d.label)).toEqual(['TDS statement', 'TDS certificates', 'Advance tax', 'Year end']);
    expect(r.datesAhead.find((d) => d.label === 'Year end')?.dueOn).toBe('2027-03-31');
    const [empty] = await w.db.insert(projects).values({ code: 'EMPTY-1', name: 'No houses (fictional)', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
    const none = await read(empty!.id);
    expect(none).toMatchObject({ hasBookings: false, projects: [] });
  });
});
