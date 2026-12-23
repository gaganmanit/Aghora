import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { postedBill, postedPayment } from '../bills/testing.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { itc180 } from './itc180.js';

let w: BillWorld;
let billId: string;
let paidId: string;

/**
 * The plan's fixture: a bill of ₹1,00,000 + 18% GST (₹18,000 input credit) dated 1 June 2026
 * from a GST-registered supplier, half paid on 1 July. Day 180 is 28 November.
 */
beforeAll(async () => {
  w = await billWorld();
  billId = await postedBill(w, w.mhVendorId, 'PS-180', '2026-06-01', 10_000_000, w.projectId, 1800);
  await postedPayment(w, w.mhVendorId, '2026-07-01', 5_900_000);
  paidId = await postedBill(w, w.contractorId, 'RC-180', '2026-06-01', 1_000_000, w.projectId, 1800);
  await postedPayment(w, w.contractorId, '2026-07-01', 1_180_000);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('Rule 37: input credit on bills unpaid after 180 days', () => {
  it('November reverses half the ITC', async () => {
    const r = await itc180(w.db, '2026-11');
    expect(r.reverse).toEqual([
      expect.objectContaining({ billId, billNo: 'PS-180', partyName: 'Pune Steel', billDate: '2026-06-01', day180: '2026-11-28', totalPaise: 11_800_000, openPaise: 5_900_000, itcPaise: 1_800_000, reversePaise: 900_000 }),
    ]);
    expect(r.takeBack).toEqual([]);
    expect((await itc180(w.db, '2026-10')).reverse).toEqual([]);
  });

  it('fully paid bill never listed', async () => {
    for (const month of ['2026-11', '2026-12']) {
      const r = await itc180(w.db, month);
      expect([...r.reverse, ...r.takeBack].some((x) => x.billId === paidId)).toBe(false);
    }
  });

  it('ticket 15 days before day 180, none for supervisors', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'itc_180_days'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 72, level3Hours: 168, level1Role: 'accountant', level2Role: 'accountant', level3Role: 'owner', active: true });
    await evaluateEscalations(w.db, new Date('2026-11-12T05:00:00Z'));
    const mine = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'itc_180_days'), eq(escalationTickets.entityId, billId)));
    expect(await mine()).toEqual([]);
    await evaluateEscalations(w.db, new Date('2026-11-13T05:00:00Z'));
    const tickets = await mine();
    expect(tickets).toEqual([expect.objectContaining({ status: 'open', level: 1, projectId: null, entityType: 'purchase_bill', link: `/bills/${billId}`, title: expect.stringContaining('Bill near 180 days unpaid') })]);
    expect(tickets[0]!.title).not.toContain('RC-180');
    const forSupervisor = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'itc_180_days'), ticketVisibility(w.supervisor.id)));
    expect(forSupervisor).toEqual([]);
    const forAccountant = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'itc_180_days'), ticketVisibility(w.accountant.id)));
    expect(forAccountant).toHaveLength(1);
  });

  it('December takes it back after payment', async () => {
    await postedPayment(w, w.mhVendorId, '2026-12-10', 5_900_000);
    const r = await itc180(w.db, '2026-12');
    expect(r.reverse).toEqual([]);
    expect(r.takeBack).toEqual([expect.objectContaining({ billId, billNo: 'PS-180', paidSinceLastMonthPaise: 5_900_000, takeBackPaise: 900_000 })]);
    // Paid in full: the ticket resolves.
    await evaluateEscalations(w.db, new Date('2026-12-11T05:00:00Z'));
    const [t] = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'itc_180_days'), eq(escalationTickets.entityId, billId)));
    expect(t).toMatchObject({ status: 'resolved' });
  });

  it('the GST summary shows the Rule 37 lines, each with CA to confirm the month', async () => {
    const nov = (await call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=2026-11')).json();
    expect(nov.itcLines).toEqual(expect.arrayContaining([
      { key: 'rule37_reverse', label: 'ITC to reverse: bills unpaid after 180 days (Rule 37)', paise: 900_000, note: 'CA to confirm the month' },
      { key: 'rule37_take_back', label: 'ITC you may take back', paise: 0, note: 'CA to confirm the month' },
    ]));
    expect(nov.rule37.reverse).toHaveLength(1);
    const dec = (await call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=2026-12')).json();
    expect(dec.itcLines.find((l: { key: string }) => l.key === 'rule37_take_back').paise).toBe(900_000);
    const csv = (await call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=2026-11&format=csv')).body;
    expect(csv).toContain('rule37_reverse,,,,9000.00');
    const supervisor = await call(w.app, w.supervisor, 'GET', '/api/reports/gst-summary?month=2026-11');
    expect(supervisor.statusCode).toBe(403);
  });
});
