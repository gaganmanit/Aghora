import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { postedBill, postedPayment } from '../bills/testing.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { msmeYearEnd } from './msmeYearEnd.js';

// Pass 10, 1.9 (research V2): micro and small supplier dues as on 31 March.
let w: BillWorld;
let billId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'msme_year_end'), eq(escalationTickets.status, 'open')));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-01T05:00:00Z') });
  w = await billWorld();
  await w.db.update(parties).set({ msmeType: 'micro', udyamNo: 'UDYAM-MP-23-0012345', creditDays: 30 }).where(eq(parties.id, w.vendorId));
  await w.db.update(parties).set({ msmeType: 'medium', udyamNo: 'UDYAM-MH-27-0054321', creditDays: 30 }).where(eq(parties.id, w.mhVendorId));
  billId = await postedBill(w, w.vendorId, 'SCT-50', '2027-02-18', 5_000_000);
  await postedBill(w, w.mhVendorId, 'PS-80', '2027-02-18', 8_000_000);
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

describe('MSME dues as on 31 March', () => {
  it('micro bill due 20 March shows on 1 March', async () => {
    const r = await msmeYearEnd(w.db, '2027-03-01');
    expect(r.yearEnd).toBe('2027-03-31');
    expect(r.bills).toHaveLength(1);
    expect(r.bills[0]).toMatchObject({ billId, partyId: w.vendorId, dueDate: '2027-03-20', outstandingPaise: 5_000_000, label: 'Pay before 31 March' });
    expect(r.totalPaise).toBe(5_000_000);
    expect(r.note).toBe('Paid after its limit, the bill is allowed only in the year it is paid (section 43B(h) of the 1961 Act). CA to confirm the 2025 Act section.');
    const past = await msmeYearEnd(w.db, '2027-03-25');
    expect(past.bills[0]).toMatchObject({ label: 'Past its limit' });
    const api = ok(await call(w.app, w.accountant, 'GET', '/api/reports/msme-dues?asOf=year-end'));
    expect(api.bills.map((b: { billId: string }) => b.billId)).toEqual([billId]);
    expect((await call(w.app, w.supervisor, 'GET', '/api/reports/msme-dues?asOf=year-end')).statusCode).toBe(403);
  });

  it('medium supplier never appears', async () => {
    const r = await msmeYearEnd(w.db, '2027-03-01');
    expect(r.bills.some((b) => b.partyId === w.mhVendorId)).toBe(false);
  });

  it('the rule is in place: accountant, then owner, at 0, 72 and 168 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'msme_year_end'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 72, level3Hours: 168, level1Role: 'accountant', level2Role: 'owner', level3Role: 'owner', active: true });
  });

  it('escalates from 1 March with no project', async () => {
    await evaluateEscalations(w.db, new Date('2027-02-27T06:00:00Z'));
    expect(await open()).toHaveLength(0);
    await evaluateEscalations(w.db, new Date('2027-03-01T06:00:00Z'));
    const tickets = await open();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ entityType: 'purchase_bill', entityId: billId, projectId: null });
    expect(tickets[0]!.title).toBe('Shree Cement: bill SCT-50, ₹50,000 to pay before 31 Mar 2027');
  });

  it('supervisor sees no ticket', async () => {
    const notes = ok(await call(w.app, w.supervisor, 'GET', '/api/notifications'));
    expect(JSON.stringify(notes)).not.toContain('SCT-50');
    const text = ok(await call(w.app, w.supervisor, 'GET', '/api/alerts/summary-text')).text as string;
    expect(text).not.toContain('SCT-50');
  });

  it('paying it removes it', async () => {
    await postedPayment(w, w.vendorId, '2027-03-01', 5_000_000);
    expect((await msmeYearEnd(w.db, '2027-03-01')).bills).toHaveLength(0);
    await evaluateEscalations(w.db, new Date('2027-03-01T08:00:00Z'));
    expect(await open()).toHaveLength(0);
  });
});
