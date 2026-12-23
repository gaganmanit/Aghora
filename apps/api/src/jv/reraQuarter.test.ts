import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, units } from '../db/schema/sales.js';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

// Pass 9, 2.7 (research J2): the quarterly list of units booked, by type, for the RERA web page
// (RERA Act 2016, section 11(1)). Counts only; MP RERA's form and due date are not invented.
let w: VoucherWorld;
let devId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'GV-Q', name: 'Green Valley Phase Q (fictional)', type: 'development', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' }).returning();
  devId = p!.id;
  const [client] = await w.db.insert(parties).values({ type: 'client', name: 'Fictional allottees' }).returning();
  const unit = async (unitNo: string, unitType: string, share: 'sale' | 'landowner' = 'sale') =>
    (await w.db.insert(units).values({ projectId: devId, unitNo, unitType, areaSqft: '1100', ratePaise: 360_000, share, createdBy: w.owner.id }).returning())[0]!.id;
  const book = (unitId: string, bookingDate: string, cancelledOn?: string) =>
    w.db.insert(bookings).values({
      bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'unit', projectId: devId, unitId, clientPartyId: client!.id, bookingDate,
      agreementDate: bookingDate, agreementValuePaise: 400_000_000, gstBps: 500, createdBy: w.accountant.id,
      stage: cancelledOn ? 'cancelled' : 'booked', cancelledAt: cancelledOn ? new Date(`${cancelledOn}T06:00:00Z`) : null, cancelReason: cancelledOn ? 'Fictional cancellation' : null,
    });
  const twoBed: string[] = [];
  for (let i = 1; i <= 10; i++) twoBed.push(await unit(`A-${i}`, '2 BHK'));
  const threeBed = [await unit('B-1', '3 BHK'), await unit('B-2', '3 BHK')];
  await unit('L-1', '2 BHK', 'landowner');
  // 3 two-bedroom units booked by 31 December, one of them cancelled on 20 December.
  await book(twoBed[0]!, '2026-10-05');
  await book(twoBed[1]!, '2026-11-12');
  await book(twoBed[2]!, '2026-11-20', '2026-12-20');
  // Booked in the second quarter, still live; and one booked after the quarter.
  await book(threeBed[0]!, '2026-09-10');
  await book(twoBed[3]!, '2027-01-05');
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

describe('RERA quarterly list of units booked', () => {
  it('cancelled booking is not booked', async () => {
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${devId}/rera-quarter?quarter=2026-Q3`));
    expect(r).toMatchObject({ quarter: '2026-Q3', from: '2026-10-01', to: '2026-12-31', projectCode: 'GV-Q' });
    expect(r.rows).toEqual([
      { unitType: '2 BHK', total: 10, booked: 2, bookedInQuarter: 2, available: 8 },
      { unitType: '3 BHK', total: 2, booked: 1, bookedInQuarter: 0, available: 1 },
    ]);
    expect(r.totals).toEqual({ total: 12, booked: 3, bookedInQuarter: 2, available: 9 });
    expect(r.note).toContain('MP RERA to confirm the form and due date');
  });

  it('a booking cancelled after the quarter still counts at its end', async () => {
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${devId}/rera-quarter?quarter=2026-Q2`));
    expect(r).toMatchObject({ from: '2026-07-01', to: '2026-09-30' });
    expect(r.rows).toEqual([
      { unitType: '2 BHK', total: 10, booked: 0, bookedInQuarter: 0, available: 10 },
      { unitType: '3 BHK', total: 2, booked: 1, bookedInQuarter: 1, available: 1 },
    ]);
    const q4 = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${devId}/rera-quarter?quarter=2026-Q4`));
    expect(q4).toMatchObject({ from: '2027-01-01', to: '2027-03-31' });
    expect(q4.rows[0]).toEqual({ unitType: '2 BHK', total: 10, booked: 3, bookedInQuarter: 1, available: 7 });
  });

  it('turnkey has none', async () => {
    const res = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${w.projectId}/rera-quarter?quarter=2026-Q3`), 404);
    expect(res.code).toBe('NOT_A_DEVELOPMENT_PROJECT');
    ok(await call(w.app, w.accountant, 'GET', `/api/projects/${devId}/rera-quarter?quarter=2026-Q5`), 400);
    ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${devId}/rera-quarter?quarter=2026-Q3`), 403);
  });
});
