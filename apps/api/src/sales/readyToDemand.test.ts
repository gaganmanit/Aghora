import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';
import { readyToDemand } from './readyToDemand.js';

// Pass 9, 2.3 (research B1, U8): a client stage is linked to the site milestones that finish it,
// and stages done on site and not yet demanded are listed and escalated.
let w: BillWorld;
let bookingId: string;
const stage = new Map<string, string>();
const milestone = new Map<string, string>();
let woId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const link = (name: string, siteMilestones: string[] | null, user: Signed = w.accountant) =>
  go(user, 'PUT', `/api/bookings/${bookingId}/stages/${stage.get(name)}/site-link`, { siteMilestones });
const achieve = (name: string, achievedOn: string) =>
  go(w.manager, 'POST', `/api/work-orders/${woId}/milestones/${milestone.get(name)}/achieve`, { achievedOn });
const ready = async (user: Signed = w.accountant) => ok(await go(user, 'GET', '/api/sales/ready-to-demand')) as Array<{ stageId: string; stageName: string; siteDoneOn: string; amountPaise: number; bookingNo: string; clientName: string }>;
const tickets = (stageId: string) => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'demand_not_raised'), eq(escalationTickets.entityId, stageId)));

beforeAll(async () => {
  // The clock is 13 Jan 2027, 10:30 IST for the whole file.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-13T05:00:00Z') });
  w = await billWorld();
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 10_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
  const names = ['Plinth', 'Slab 1', 'Slab 2', 'Handover'];
  const rows = await w.db.insert(bookingStages).values(names.map((name, i) => ({ bookingId, lineNo: i + 1, name, bps: 2500, amountPaise: 2_500_000 }))).returning();
  for (const r of rows) stage.set(r.name, r.id);
  const gupta = await contractor(w, 'Gupta Masonry (fictional)', 'ABCPG1234K');
  const wo = await issuedWorkOrder(w, gupta, 'Frame', {
    woDate: '2026-12-01',
    milestones: [{ name: 'Ground floor roof slab cast' }, { name: 'First floor roof slab cast' }, { name: 'Parapet done' }, { name: 'Plinth' }],
  });
  woId = wo.id;
  const issued = ok(await go(w.manager, 'GET', `/api/work-orders/${wo.id}`));
  for (const m of issued.milestones) milestone.set(m.name, m.id);
}, 60_000);
afterAll(async () => { vi.useRealTimers(); await w?.ctx.close(); });

describe('site milestones of a project', () => {
  it('lists the issued work orders\' milestones, with the done date', async () => {
    ok(await achieve('Plinth', '2026-12-20'));
    const list = ok(await go(w.accountant, 'GET', `/api/projects/${w.projectId}/site-milestones`));
    expect(list).toEqual(expect.arrayContaining([
      { name: 'Ground floor roof slab cast', doneOn: null },
      { name: 'Plinth', doneOn: '2026-12-20' },
    ]));
    ok(await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/site-milestones`), 403);
  });

  it('a link names 1 to 5 milestones from that list, or none', async () => {
    expect(ok(await link('Slab 1', ['Somewhere else']), 422).code).toBe('SITE_MILESTONE_UNKNOWN');
    ok(await link('Slab 1', []), 400);
    ok(await link('Slab 1', ['Plinth'], w.supervisor), 403);
    ok(await link('Slab 2', ['ground floor roof slab cast']));
    ok(await link('Slab 2', null));
    const b = ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`));
    expect(b.stages.find((s: { name: string }) => s.name === 'Slab 2').siteMilestones).toBeNull();
  });
});

describe('ready to demand', () => {
  it('unlinked stage keeps the name match', async () => {
    const list = await ready();
    expect(list.map((r) => r.stageName)).toEqual(['Plinth']);
    expect(list[0]).toMatchObject({ siteDoneOn: '2026-12-20', amountPaise: 2_500_000, clientName: 'Verma Developers' });
    expect((await readyToDemand(w.db)).map((r) => r.stageId)).toEqual([stage.get('Plinth')]);
  });

  it('linked stage is done when its milestones are', async () => {
    ok(await link('Slab 1', ['Ground floor roof slab cast']));
    expect((await ready()).map((r) => r.stageName)).toEqual(['Plinth']);
    ok(await achieve('Ground floor roof slab cast', '2027-01-10'));
    const row = (await ready()).find((r) => r.stageName === 'Slab 1');
    expect(row).toMatchObject({ siteDoneOn: '2027-01-10' });
    const detail = ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`));
    const s = detail.stages.find((x: { name: string }) => x.name === 'Slab 1');
    expect(s.siteMilestones).toEqual(['Ground floor roof slab cast']);
    expect(s.siteDone).toEqual({ source: 'milestone', date: '2027-01-10' });
  });

  it('two milestones need both', async () => {
    ok(await link('Slab 2', ['First floor roof slab cast', 'Parapet done']));
    ok(await achieve('First floor roof slab cast', '2027-01-11'));
    expect((await ready()).map((r) => r.stageName)).not.toContain('Slab 2');
    ok(await achieve('Parapet done', '2027-01-12'));
    expect((await ready()).find((r) => r.stageName === 'Slab 2')).toMatchObject({ siteDoneOn: '2027-01-12' });
  });

  it('escalates after three days, resolves on demand', async () => {
    const rules = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'demand_not_raised'));
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ level1Role: 'accountant', level2Role: 'owner', active: true });
    await evaluateEscalations(w.db, new Date('2027-01-12T05:00:00Z'));
    expect(await tickets(stage.get('Slab 1')!)).toHaveLength(0);
    await evaluateEscalations(w.db, new Date('2027-01-13T05:00:00Z'));
    const opened = await tickets(stage.get('Slab 1')!);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ status: 'open', projectId: null });
    // Raising the demand needs no early reason: the linked milestone is done.
    ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stage.get('Slab 1')}/demand`, { invoiceDate: '2027-01-13' }), 201);
    expect((await ready()).map((r) => r.stageName)).not.toContain('Slab 1');
    await evaluateEscalations(w.db, new Date('2027-01-13T06:00:00Z'));
    expect((await tickets(stage.get('Slab 1')!))[0]!.status).toBe('resolved');
  });

  it('supervisor sees no ticket', async () => {
    const visible = await w.db.select().from(escalationTickets)
      .where(and(eq(escalationTickets.source, 'demand_not_raised'), ticketVisibility(w.supervisor.id)));
    expect(visible).toHaveLength(0);
    const all = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'demand_not_raised'), ticketVisibility(w.accountant.id)));
    expect(all.length).toBeGreaterThan(0);
    ok(await go(w.supervisor, 'GET', '/api/sales/ready-to-demand'), 403);
  });
});
