import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { issuedWorkOrder } from '../test/workOrders.js';

/** Pass 8, 3.1: an issue to a labour contractor names the work order the material is for. */
let w: BillWorld;
let cement: string;
let twoOrders: string;
let oneOrder: string;
let wo1: string;
let wo2: string;
let single: string;
let otherSite: string;
const TODAY = todayIst();

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  twoOrders = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Gupta Masonry', pan: 'ABCPG1234K', profile: { model: 'labour_only' } }), 201).id;
  oneOrder = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Yadav Plaster', pan: 'ABCPY1234K', profile: { model: 'labour_only' } }), 201).id;
  wo1 = (await issuedWorkOrder(w, twoOrders, 'Brickwork')).id;
  wo2 = (await issuedWorkOrder(w, twoOrders, 'Plaster')).id;
  single = (await issuedWorkOrder(w, oneOrder, 'Plaster')).id;
  // Yadav also works on the other site: that order is not for this site's issues.
  otherSite = (await issuedWorkOrder(w, oneOrder, 'Flooring', { projectId: w.otherProjectId })).id;
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '500',
    unitCostPaise: 38_000, valuePaise: 19_000_000, sourceType: 'test', createdBy: w.owner.id,
  });
}, 90_000);

afterAll(async () => {
  await w?.ctx.close();
});

const issue = (body: Record<string, unknown>) =>
  call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '10', ...body });

describe('the work order on a stock issue', () => {
  it('two open orders need a choice', async () => {
    const res = await issue({ contractorId: twoOrders });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'WORK_ORDER_REQUIRED', message: ERROR_MESSAGES.WORK_ORDER_REQUIRED });
    const named = ok(await issue({ contractorId: twoOrders, workOrderId: wo2 }), 201);
    expect(named.workOrderId).toBe(wo2);
  });

  it('one open order is filled in', async () => {
    const mv = ok(await issue({ contractorId: oneOrder }), 201);
    expect(mv.workOrderId).toBe(single);
    // 3.9: the supervisor's reply carries no rate, value or billed figure.
    expect(JSON.stringify(mv)).not.toMatch(/ratePaise|billedPaise|heldPaise|valuePaise|cashHeldPaise/);
    const [row] = await w.db.select().from(stockMovements).where(eq(stockMovements.id, mv.id));
    expect(row!.workOrderId).toBe(single);
  });

  it("another contractor's order refused", async () => {
    for (const workOrderId of [single, otherSite]) {
      const res = await issue({ contractorId: twoOrders, workOrderId });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ code: 'WORK_ORDER_NOT_CONTRACTORS', message: ERROR_MESSAGES.WORK_ORDER_NOT_CONTRACTORS });
    }
    // An order of the right contractor on another site is refused too.
    const res = await issue({ contractorId: oneOrder, workOrderId: otherSite });
    expect(res.json().code).toBe('WORK_ORDER_NOT_CONTRACTORS');
    // An order without a contractor means nothing.
    expect((await issue({ workOrderId: wo1 })).json().code).toBe('WORK_ORDER_NOT_CONTRACTORS');
  });

  it('a closed order is not chosen or filled in', async () => {
    ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo1}/close`, { reason: 'Brickwork finished' }));
    // Only the plaster order is open now, so it is filled in.
    expect(ok(await issue({ contractorId: twoOrders }), 201).workOrderId).toBe(wo2);
    expect((await issue({ contractorId: twoOrders, workOrderId: wo1 })).json().code).toBe('WORK_ORDER_NOT_CONTRACTORS');
  });

  it('retry with the same request id and order is idempotent', async () => {
    const requestId = crypto.randomUUID();
    const body = { contractorId: oneOrder, workOrderId: single, requestId, expectedOperatorId: w.supervisor.id, qty: '3' };
    const first = ok(await issue(body), 201);
    const again = ok(await issue(body), 201);
    expect(again.id).toBe(first.id);
    expect(again.workOrderId).toBe(single);
    const rows = await w.db.select().from(stockMovements).where(eq(stockMovements.requestId, requestId));
    expect(rows).toHaveLength(1);
    // Supervisors get no money on the issue.
    expect(JSON.stringify(again)).not.toMatch(/Paise/);
  });
});
