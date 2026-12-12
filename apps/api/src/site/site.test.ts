import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { stockMovements } from '../db/schema/procurement.js';
import { dprAlignments, dprManpower } from '../db/schema/site.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let ramesh: string; // mason ₹700
let suresh: string; // helper ₹500
let mahesh: string; // helper ₹500
let task: { id: string };
let cement: string;
let contractor: string;
let woItem: { id: string };
let normId: string;

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const code = (res: { statusCode: number; body: string }) => JSON.parse(res.body).code as string;

function day(n: number): string {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
const TODAY = day(0);

async function photo(u: Signed, docType: string, docId: string) {
  return upload(w.app, u, { docType, docId }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
}

beforeAll(async () => {
  w = await billWorld();
  const labourer = async (name: string, trade: string, dailyRatePaise: number) =>
    (await w.db.insert(parties).values({ type: 'labour', name, trade, dailyRatePaise }).returning({ id: parties.id }))[0]!.id;
  ramesh = await labourer('Ramesh', 'Mason', 70_000);
  suresh = await labourer('Suresh', 'Helper', 50_000);
  mahesh = await labourer('Mahesh', 'Helper', 50_000);

  // A plaster contractor on an issued work order whose scope line carries a cement norm.
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  normId = ok(await call(w.app, w.manager, 'POST', '/api/norms', { name: 'Plaster 12 mm 1:6', activityUom: 'sqft', itemId: cement, qtyPerUnit: '0.1', tolerancePct: 10 }), 201).id;
  contractor = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Gupta Plaster Works', pan: 'ABCPG1234K', profile: { model: 'labour_only' } }), 201).id;
  const card = ok(
    await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
      contractorId: contractor,
      title: 'Gupta labour rates',
      validFrom: '2026-11-01',
      items: [{ description: 'Plaster 12 mm labour', uom: 'sqft', measureType: 'area', ratePaise: 1200, gstBps: 0, normId }],
    }),
    201,
  );
  const wo = ok(
    await call(w.app, w.accountant, 'POST', '/api/work-orders', {
      contractorId: contractor,
      projectId: w.projectId,
      rateCardId: card.id,
      contractModel: 'labour_only',
      title: 'Internal plaster, Block A',
      woDate: '2026-11-15',
      retentionBps: 500,
      items: [{ rateItemId: card.items[0].id, qty: '5000' }],
    }),
    201,
  );
  ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  woItem = ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {})).items[0];

  // 100 bags on site; the supervisor issues 20 today.
  await w.db.insert(stockMovements).values({
    projectId: w.projectId,
    itemId: cement,
    date: day(3),
    type: 'GRN_IN',
    qty: '100',
    unitCostPaise: 38_000,
    valuePaise: 3_800_000,
    sourceType: 'test',
    createdBy: w.owner.id,
  });
  ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '20', note: 'Plaster' }), 201);
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('project tasks and attendance', () => {
  it('supervisors keep the task list of their sites', async () => {
    task = ok(await call(w.app, w.supervisor, 'POST', `/api/projects/${w.projectId}/tasks`, { name: 'Block A brickwork', code: 'BW-A' }), 201);
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/projects/${w.projectId}/tasks`, { name: 'Block A brickwork' }))).toBe('TASK_NAME_TAKEN');
    expect((await call(w.app, w.accountant, 'POST', `/api/projects/${w.projectId}/tasks`, { name: 'x' })).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', `/api/projects/${w.otherProjectId}/tasks`, { name: 'x' })).statusCode).toBe(403);
    const other = ok(await call(w.app, w.manager, 'POST', `/api/projects/${w.otherProjectId}/tasks`, { name: 'Excavation' }), 201);
    expect(code(await call(w.app, w.supervisor, 'PUT', `/api/projects/${w.projectId}/attendance/${day(1)}`, { entries: [{ partyId: ramesh, status: 'P', taskId: other.id }] }))).toBe('BAD_TASK');
  });

  it('attendance carries the task; labour cost is reported by task', async () => {
    const res = ok(
      await call(w.app, w.supervisor, 'PUT', `/api/projects/${w.projectId}/attendance/${day(1)}`, {
        entries: [
          { partyId: ramesh, status: 'P', taskId: task.id, otHours: '2' },
          { partyId: suresh, status: 'H', taskId: task.id },
          { partyId: mahesh, status: 'P' },
        ],
      }),
    );
    expect(res.entries[0]).toMatchObject({ partyId: ramesh, taskId: task.id });
    const rows = await w.db.select().from(attendance).where(eq(attendance.taskId, task.id));
    expect(rows).toHaveLength(2);

    const tasks = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/tasks`));
    expect(tasks[0]).toMatchObject({ name: 'Block A brickwork', labourDays: '1.5', lastWorked: day(1) });

    expect((await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/task-costs?from=${day(7)}&to=${TODAY}`)).statusCode).toBe(403);
    const costs = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${w.projectId}/task-costs?from=${day(7)}&to=${TODAY}`));
    // Ramesh: ₹700 + 2 h OT at ₹700/8 an hour (multiplier 1) = ₹175 → ₹875; Suresh half day ₹250.
    expect(costs.tasks[0]).toMatchObject({ taskName: 'Block A brickwork', labourers: 2, days: '1.5', otHours: '2.0', costPaise: 87_500 + 25_000 });
    expect(costs.tasks[1]).toMatchObject({ taskId: null, taskName: 'Not tagged', costPaise: 50_000 });
    expect(costs.totalPaise).toBe(162_500);
  });

  it('keeps one group photo record per site and day, inside the back-dating window', async () => {
    await w.db.update((await import('../db/schema/masters.js')).projects).set({ geofenceLat: 23.2599, geofenceLng: 77.4126, geofenceRadiusM: 200 });
    const d = ok(await call(w.app, w.supervisor, 'POST', `/api/projects/${w.projectId}/attendance/${day(1)}/day`, { lat: 23.2699, lng: 77.4126, note: 'Morning muster' }));
    expect(d.day).toMatchObject({ open: true, outsideGeofence: true, note: 'Morning muster' });
    expect(d.day.distanceM).toBeGreaterThan(1000);
    ok(await photo(w.supervisor, 'attendance_day', d.day.id), 201);
    const again = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/attendance/${day(1)}/day`));
    expect(again.day.attachments).toHaveLength(1);

    expect(code(await call(w.app, w.supervisor, 'POST', `/api/projects/${w.projectId}/attendance/${day(10)}/day`, {}))).toBe('BACKDATE_NOT_ALLOWED');
    const old = ok(await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/attendance/${day(10)}/day`, {}));
    expect(old.day.open).toBe(false);
    expect((await photo(w.manager, 'attendance_day', old.day.id)).statusCode).toBe(409);
    expect((await call(w.app, w.supervisor, 'GET', `/api/projects/${w.otherProjectId}/attendance/${day(1)}/day`)).statusCode).toBe(403);
  });
});

describe('daily progress report', () => {
  let dpr: Record<string, any>;

  const body = (over: Record<string, unknown> = {}) => ({
    projectId: w.projectId,
    reportDate: TODAY,
    weather: 'clear',
    manpower: [{ contractorId: contractor, trade: 'Plaster mason', headcount: 6 }],
    machinery: 'Mixer 1, scaffolding Block A',
    work: [
      { activity: 'Internal plaster', location: 'Block A, ground floor', qty: '150', uom: 'sqft', pctComplete: 20, woItemId: woItem.id },
      { activity: 'Curing of slab', location: 'Block A roof' },
    ],
    materials: [{ itemId: cement, qty: '20', contractorId: contractor }],
    hindrances: [{ category: 'material', description: 'Sand short, plaster stopped at 3 pm', hoursLost: 2 }],
    ...over,
  });

  it('starts from what the site already recorded that day', async () => {
    await call(w.app, w.supervisor, 'PUT', `/api/projects/${w.projectId}/attendance/${TODAY}`, {
      entries: [
        { partyId: ramesh, status: 'P' },
        { partyId: suresh, status: 'P' },
        { partyId: mahesh, status: 'A' },
      ],
    });
    const ctx = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/dpr-context/${TODAY}`));
    expect(ctx.existing).toBeNull();
    expect(ctx.direct).toEqual([
      { trade: 'Helper', headcount: 1 },
      { trade: 'Mason', headcount: 1 },
    ]);
    expect(ctx.issued).toEqual([{ itemId: cement, itemName: 'Cement OPC 53', uom: 'bag', qty: '20.000' }]);
    expect(ctx.woItems).toHaveLength(1);
    expect(ctx.woItems[0]).toMatchObject({ id: woItem.id, contractorName: 'Gupta Plaster Works', normId });
  });

  it('checks scope lines, norms and the date', async () => {
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/dpr', body({ work: [{ activity: 'Plaster', qty: '10', uom: 'sqm', woItemId: woItem.id }] })))).toBe('NORM_UOM_MISMATCH');
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/dpr', body({ reportDate: day(-1) })))).toBe('FUTURE_DATE');
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/dpr', body({ projectId: w.otherProjectId })))).toBe('PROJECT_FORBIDDEN');
    expect((await call(w.app, w.accountant, 'POST', '/api/dpr', body())).statusCode).toBe(403);
  });

  it('shows the contractor alignment live on the draft', async () => {
    dpr = ok(await call(w.app, w.supervisor, 'POST', '/api/dpr', body()), 201);
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/dpr', body()))).toBe('DPR_EXISTS');
    expect(dpr).toMatchObject({ status: 'draft', docNo: null, totalHeadcount: 8 });
    expect(dpr.work[0]).toMatchObject({ contractorId: contractor, normId, normName: 'Plaster 12 mm 1:6', qty: '150.000' });
    expect(dpr.alignment).toEqual([
      expect.objectContaining({ contractorName: 'Gupta Plaster Works', itemName: 'Cement OPC 53', workQty: '150.000', expectedQty: '15.000', actualQty: '20.000', varianceBps: 3333, flag: 'over', live: true }),
    ]);
  });

  it('needs a photo and no more material than was issued', async () => {
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/dpr/${dpr.id}/submit`, {}))).toBe('PHOTO_REQUIRED');
    ok(await photo(w.supervisor, 'dpr', dpr.id), 201);
    dpr = ok(await call(w.app, w.supervisor, 'PATCH', `/api/dpr/${dpr.id}`, { expectedUpdatedAt: dpr.updatedAt, materials: [{ itemId: cement, qty: '25', contractorId: contractor }] }));
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/dpr/${dpr.id}/submit`, {}))).toBe('MATERIAL_NOT_ISSUED');
    dpr = ok(await call(w.app, w.supervisor, 'PATCH', `/api/dpr/${dpr.id}`, { expectedUpdatedAt: dpr.updatedAt, materials: [{ itemId: cement, qty: '16', contractorId: contractor }] }));
  });

  it('submits with direct labour from attendance and the alignment stored', async () => {
    const s = ok(await call(w.app, w.supervisor, 'POST', `/api/dpr/${dpr.id}/submit`, {}));
    expect(s).toMatchObject({ status: 'submitted', docNo: 'DPR/26-27/00001' });
    expect(s.submittedAt).toBeTruthy();
    const mp = await w.db.select().from(dprManpower).where(eq(dprManpower.dprId, dpr.id));
    expect(mp.filter((m) => m.source === 'direct').map((m) => [m.trade, m.headcount])).toEqual([
      ['Helper', 1],
      ['Mason', 1],
    ]);
    const al = await w.db.select().from(dprAlignments).where(eq(dprAlignments.dprId, dpr.id));
    expect(al).toHaveLength(1);
    expect(al[0]).toMatchObject({ flag: 'ok', varianceBps: 667, toleranceBps: 1000 });
    expect(code(await call(w.app, w.supervisor, 'PATCH', `/api/dpr/${dpr.id}`, { notes: 'x' }))).toBe('NOT_EDITABLE');
  });

  it('is reviewed by a manager or the owner, not its writer', async () => {
    expect((await call(w.app, w.supervisor, 'POST', `/api/dpr/${dpr.id}/approve`, {})).statusCode).toBe(403);
    const r = ok(await call(w.app, w.manager, 'POST', `/api/dpr/${dpr.id}/approve`, {}));
    expect(r).toMatchObject({ status: 'posted', docNo: 'DPR/26-27/00001' });
    expect(r.reviewedAt).toBeTruthy();
    expect(code(await call(w.app, w.owner, 'POST', `/api/dpr/${dpr.id}/cancel`, { comment: 'x' }))).toBe('INVALID_TRANSITION');
  });

  it('lists reports with headline counts; supervisors see their sites only', async () => {
    const list = ok(await call(w.app, w.supervisor, 'GET', '/api/dpr'));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ headcount: 8, workCount: 2, openHindrances: 1, photoCount: 1, activities: 'Internal plaster, Curing of slab' });
    const ctx = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/dpr-context/${TODAY}`));
    expect(ctx.existing).toMatchObject({ id: dpr.id, status: 'posted' });
    expect(ctx.openHindrances).toHaveLength(1);
  });

  it('summarises today, blockers and variances; blockers are resolved from the site', async () => {
    // A second day with an over-issue, for the variance list.
    ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: day(1), qty: '30' }), 201);
    const d2 = ok(
      await call(w.app, w.supervisor, 'POST', '/api/dpr', body({ reportDate: day(1), hindrances: [], materials: [{ itemId: cement, qty: '30', contractorId: contractor }] })),
      201,
    );
    ok(await photo(w.supervisor, 'dpr', d2.id), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/dpr/${d2.id}/submit`, {}));

    const s = ok(await call(w.app, w.manager, 'GET', '/api/dpr/summary'));
    expect(s).toMatchObject({ activeProjects: 2, submittedToday: 1, missingToday: 1, awaitingReview: 1, openBlockers: 1, hoursLostOpen: 2, variances7Days: 1 });
    expect(s.variances[0]).toMatchObject({ reportDate: day(1), flag: 'over', expectedQty: '15.000', actualQty: '30.000', contractorName: 'Gupta Plaster Works' });
    const mine = ok(await call(w.app, w.supervisor, 'GET', '/api/dpr/summary'));
    expect(mine.activeProjects).toBe(1);

    const hid = s.blockers[0].id;
    expect((await call(w.app, w.accountant, 'POST', `/api/dpr-hindrances/${hid}/resolve`, {})).statusCode).toBe(403);
    const after = ok(await call(w.app, w.supervisor, 'POST', `/api/dpr-hindrances/${hid}/resolve`, { note: 'Sand arrived 5 pm' }));
    expect(after.hindrances[0]).toMatchObject({ status: 'resolved', resolutionNote: 'Sand arrived 5 pm' });
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/dpr-hindrances/${hid}/resolve`, {}))).toBe('INVALID_TRANSITION');
    expect(ok(await call(w.app, w.manager, 'GET', '/api/dpr/summary')).openBlockers).toBe(0);
  });

  it('shows reported progress on the work order', async () => {
    const wo = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders?contractorId=${contractor}`))[0];
    const d = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    expect(d.items[0].reportedQty).toBe('300.000');
  });
});
