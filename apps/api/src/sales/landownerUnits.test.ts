import { afterAll, beforeAll, expect, it } from 'vitest';
import { projects } from '../db/schema/masters.js';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

// Pass 7, 2.7 (research J1): units kept for the landowners are never sold.
let w: VoucherWorld;
let projectId: string;
let ids: Record<string, string>;
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };
const fails = (res: { statusCode: number; body: string }, status: number, code?: string) => {
  expect(res.statusCode, res.body).toBe(status);
  if (code) expect(JSON.parse(res.body).code).toBe(code);
  return JSON.parse(res.body);
};
const book = (unitId: string) =>
  call(w.app, w.accountant, 'POST', '/api/bookings', { unitId, client: { name: 'Fictional unit buyer' }, bookingDate: '2026-12-20', agreementValuePaise: 400_000_000, gstBps: 500, stages: [{ name: 'All', bps: 10000 }] });

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'LO-1', name: 'Fictional landowner tower', type: 'development', reraNo: 'P-BPL-26-0099', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  projectId = p!.id;
  ok(await call(w.app, w.manager, 'POST', '/api/units/bulk', {
    projectId,
    units: [
      { unitNo: 'L-1', unitType: '2BHK', areaSqft: '1200', ratePaise: 350_000 },
      { unitNo: 'L-2', unitType: '2BHK', areaSqft: '1200', ratePaise: 350_000 },
      { unitNo: 'L-3', unitType: '2BHK', areaSqft: '1200', ratePaise: 350_000 },
    ],
  }), 201);
  const list = ok(await call(w.app, w.accountant, 'GET', `/api/units?projectId=${projectId}`)) as { id: string; unitNo: string }[];
  ids = Object.fromEntries(list.map((u) => [u.unitNo, u.id]));
});
afterAll(async () => { await w?.ctx.close(); });

it('landowner unit cannot be booked', async () => {
  const u = ok(await call(w.app, w.manager, 'PATCH', `/api/units/${ids['L-1']}`, { share: 'landowner', landownerNote: 'Fictional allotment to the landowners' }));
  expect(u).toMatchObject({ share: 'landowner', landownerNote: 'Fictional allotment to the landowners', status: 'available' });
  const res = fails(await book(ids['L-1']!), 409, 'UNIT_LANDOWNER_SHARE');
  expect(res.message).toBe("This unit is the landowners' share and cannot be sold.");
});

it('supervisor cannot mark a unit', async () => {
  fails(await call(w.app, w.supervisor, 'PATCH', `/api/units/${ids['L-2']}`, { share: 'landowner' }), 403);
  fails(await call(w.app, w.accountant, 'PATCH', `/api/units/${ids['L-2']}`, { share: 'landowner' }), 403);
});

it('booked unit cannot be marked', async () => {
  ok(await book(ids['L-3']!), 201);
  fails(await call(w.app, w.owner, 'PATCH', `/api/units/${ids['L-3']}`, { share: 'landowner' }), 409);
  const list = ok(await call(w.app, w.accountant, 'GET', `/api/units?projectId=${projectId}`)) as { unitNo: string; share: string }[];
  expect(list.find((u) => u.unitNo === 'L-3')!.share).toBe('sale');
});
