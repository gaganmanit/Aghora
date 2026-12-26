import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
let cement: string;
let contractorA: string;
let idle: string;
const TODAY = todayIst();

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

/** An issued work order for `contractor` on the world's project. */
async function issuedWorkOrder(contractor: string) {
  const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId: contractor,
    title: 'Labour rates',
    validFrom: '2026-11-01',
    items: [{ description: 'Brickwork labour', uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0 }],
  }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId: contractor, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only',
    title: 'Brickwork', woDate: '2026-11-15', retentionBps: 500, items: [{ rateItemId: card.items[0].id, qty: '100' }],
  }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
}

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  contractorA = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Gupta Masonry', pan: 'ABCPG1234K', profile: { model: 'labour_only' } }), 201).id;
  idle = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Idle Builders', pan: 'ABCPI1234K', profile: { model: 'labour_only' } }), 201).id;
  await issuedWorkOrder(contractorA);
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '100',
    unitCostPaise: 38_000, valuePaise: 3_800_000, sourceType: 'test', createdBy: w.owner.id,
  });
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('material issued to a named contractor', () => {
  it('issues are split by contractor', async () => {
    const toA = ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '40', contractorId: contractorA }), 201);
    expect(toA.contractorId).toBe(contractorA);
    ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '10' }), 201);
    const [row] = await w.db.select().from(stockMovements).where(eq(stockMovements.id, toA.id));
    expect(row!.contractorId).toBe(contractorA);

    const ctx = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/dpr-context/${TODAY}`));
    // Pass 8, 3.1: the contractor's only open order is filled in on the issue.
    expect(ctx.issuedByContractor).toEqual([
      { itemId: cement, contractorId: contractorA, workOrderId: toA.workOrderId, workOrderNo: expect.any(String), qty: '40.000' },
      { itemId: cement, contractorId: null, workOrderId: null, workOrderNo: null, qty: '10.000' },
    ]);
    expect(toA.workOrderId).toEqual(expect.any(String));
    // The day's total is unchanged: the report still checks its split against it.
    expect(ctx.issued).toEqual([expect.objectContaining({ itemId: cement, qty: '50.000' })]);
  });

  it('a contractor without an open work order on the site is refused', async () => {
    const res = await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '1', contractorId: idle });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('CONTRACTOR_NOT_ON_SITE');
  });

  it('the same request with another contractor is a different issue', async () => {
    const requestId = crypto.randomUUID();
    const body = { projectId: w.projectId, itemId: cement, date: TODAY, qty: '2', requestId, expectedOperatorId: w.supervisor.id };
    ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { ...body, contractorId: contractorA }), 201);
    const again = await call(w.app, w.supervisor, 'POST', '/api/stock/issues', body);
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json().code).toBe('STOCK_ISSUE_CHANGED');
  });
});
