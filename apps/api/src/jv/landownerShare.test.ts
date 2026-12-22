import { afterAll, beforeAll, expect, it } from 'vitest';
import { projects } from '../db/schema/masters.js';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

// Pass 7, 2.7 (research J1): an area-share JV shows the units allotted against the area agreed.
let w: VoucherWorld;
let projectId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'JVA-1', name: 'Fictional area share', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  projectId = p!.id;
});
afterAll(async () => { await w?.ctx.close(); });

it('area share shows allotted against agreed', async () => {
  ok(await call(w.app, w.manager, 'POST', '/api/units/bulk', {
    projectId,
    units: [
      { unitNo: 'S-1', unitType: '3BHK', areaSqft: '1200', ratePaise: 350_000 },
      { unitNo: 'S-2', unitType: '3BHK', areaSqft: '1200', ratePaise: 350_000 },
      { unitNo: 'S-3', unitType: '3BHK', areaSqft: '1200', ratePaise: 350_000 },
      { unitNo: 'S-4', unitType: '3BHK', areaSqft: '1200', ratePaise: 350_000 },
      { unitNo: 'S-5', unitType: '3BHK', areaSqft: '1200', ratePaise: 350_000 },
    ],
  }), 201);
  const units = ok(await call(w.app, w.accountant, 'GET', `/api/units?projectId=${projectId}`)) as { id: string; unitNo: string }[];
  for (const u of units.filter((x) => x.unitNo === 'S-1' || x.unitNo === 'S-2')) ok(await call(w.app, w.manager, 'PATCH', `/api/units/${u.id}`, { share: 'landowner' }));
  const jv = ok(await call(w.app, w.manager, 'POST', '/api/jv', {
    name: 'Fictional parcel', village: 'Kolar', district: 'Bhopal', khasraNos: '1/1', areaSqft: '20000',
    shareModel: 'area', ownerShareBps: 4000, status: 'active', projectId,
    landowners: [{ name: 'Fictional landowner', shareBps: 10000 }], tranches: [],
  }), 201);
  const detail = ok(await call(w.app, w.accountant, 'GET', `/api/jv/${jv.id}`));
  expect(detail).toMatchObject({ landownerAreaSqft: 2400, targetAreaSqft: 2400, totalSaleableSqft: 6000 });
});
