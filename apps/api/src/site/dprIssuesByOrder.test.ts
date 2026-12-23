import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { eq } from 'drizzle-orm';
import { workOrders } from '../db/schema/contracts.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

/** Pass 8, 3.1: the daily report starts with the day's issues split by contractor and work order. */
let w: BillWorld;
let cement: string;
let a: string;
let wo1: string;
let wo2: string;
let other: string;
const TODAY = todayIst();

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  a = await contractor(w, 'Gupta Masonry', 'ABCPG1234K');
  other = await contractor(w, 'Yadav Plaster', 'ABCPY1234K');
  wo1 = (await issuedWorkOrder(w, a, 'Brickwork')).id;
  wo2 = (await issuedWorkOrder(w, a, 'Plaster')).id;
  await issuedWorkOrder(w, other, 'Flooring');
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '100',
    unitCostPaise: 38_000, valuePaise: 3_800_000, sourceType: 'test', createdBy: w.owner.id,
  });
}, 90_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('report prefill by work order', () => {
  it('prefill splits by order', async () => {
    const issue = (qty: string, workOrderId: string) =>
      call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty, contractorId: a, workOrderId });
    ok(await issue('30', wo1), 201);
    ok(await issue('10', wo2), 201);
    ok(await issue('10', wo1), 201);
    const ctx = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/dpr-context/${TODAY}`));
    expect(ctx.issuedByContractor).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId: cement, contractorId: a, workOrderId: wo1, qty: '40.000' }),
      expect.objectContaining({ itemId: cement, contractorId: a, workOrderId: wo2, qty: '10.000' }),
    ]));
    expect(ctx.issuedByContractor).toHaveLength(2);
    // 3.9: the supervisor's report context names no rate, billed or held money.
    expect(JSON.stringify(ctx)).not.toMatch(/ratePaise|billedPaise|heldPaise|cashHeldPaise/);
  });

  it("the report's material row keeps the order and checks it", async () => {
    const body = (workOrderId: string | undefined, contractorId = a) => ({
      projectId: w.projectId, reportDate: TODAY, weather: 'clear',
      work: [{ activity: 'Brickwork first floor' }],
      materials: [{ itemId: cement, qty: '40', contractorId, ...(workOrderId ? { workOrderId } : {}) }],
    });
    const bad = await call(w.app, w.supervisor, 'POST', '/api/dpr', body(wo1, other));
    expect(bad.statusCode, bad.body).toBe(422);
    expect(bad.json().code).toBe('WORK_ORDER_NOT_CONTRACTORS');
    const dpr = ok(await call(w.app, w.supervisor, 'POST', '/api/dpr', body(wo1)), 201);
    expect(dpr.materials).toEqual([expect.objectContaining({ itemId: cement, contractorId: a, workOrderId: wo1, workOrderNo: expect.any(String) })]);
    const again = ok(await call(w.app, w.supervisor, 'GET', `/api/dpr/${dpr.id}`));
    expect(again.materials[0].workOrderId).toBe(wo1);
  });

  it('a draft that names an order closed since can still be saved (M-10)', async () => {
    const day = '2026-12-20';
    const body = { projectId: w.projectId, reportDate: day, weather: 'clear', work: [{ activity: 'Plaster ground floor' }], materials: [{ itemId: cement, qty: '5', contractorId: a, workOrderId: wo2 }] };
    const dpr = ok(await call(w.app, w.manager, 'POST', '/api/dpr', body), 201);
    await w.db.update(workOrders).set({ workStatus: 'closed', closeReason: 'Work finished', closedAt: new Date() }).where(eq(workOrders.id, wo2));
    const saved = ok(await call(w.app, w.manager, 'PATCH', `/api/dpr/${dpr.id}`, { expectedUpdatedAt: dpr.updatedAt, notes: 'Plaster done' }));
    expect(saved.materials[0].workOrderId).toBe(wo2);
    // A new report cannot name the closed order.
    const fresh = await call(w.app, w.manager, 'POST', '/api/dpr', { ...body, reportDate: '2026-12-21' });
    expect(fresh.json().code).toBe('WORK_ORDER_NOT_CONTRACTORS');
  });
});
