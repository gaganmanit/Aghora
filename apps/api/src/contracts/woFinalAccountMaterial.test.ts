import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';
import { workOrderFinalAccount } from './finalAccount.js';

/**
 * Pass 10 review M-9: material used over the norm and not yet deducted is part of the figure the
 * owner ticks to close a contractor's order, as an advance or a recovery outstanding is.
 */
let w: BillWorld;
let wo: { id: string };
const TODAY = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await billWorld();
  const cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Fictional cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '500', unitCostPaise: 38_000, valuePaise: 19_000_000, sourceType: 'test', createdBy: w.owner.id,
  });
  const v = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
  const norm = ok(await call(w.app, w.manager, 'POST', '/api/norms', { name: 'Slab cement', activityUom: 'cum', itemId: cement, qtyPerUnit: '8', tolerancePct: 3 }), 201).id;
  wo = await issuedWorkOrder(w, v, 'Fictional slab', { normId: norm });
  // 20 bags given, nothing measured: all 20 are over the norm, ₹380 a bag.
  ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '20', contractorId: v }), 201);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('review M-9: material over the norm at close', () => {
  it('is in the figure to tick', async () => {
    const fa = await workOrderFinalAccount(w.db, wo.id);
    expect(fa.materialOverNorm).toEqual([expect.objectContaining({ excessQty: '20.000', excessValuePaise: 760_000, unrecoveredPaise: 760_000 })]);
    expect(fa).toMatchObject({ advanceOutstandingPaise: 0, openRecoveriesPaise: 0, materialUnrecoveredPaise: 760_000, toAcknowledgePaise: 760_000 });
  });

  it('a manager cannot close the order, and the owner closes it ticking the figure', async () => {
    const close = (actor: typeof w.owner, body: Record<string, unknown> = {}) => call(w.app, actor, 'POST', `/api/work-orders/${wo.id}/close`, { reason: 'Slab finished (fictional)', ...body });
    const refused = await close(w.manager);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('WO_FINAL_OWNER');
    expect(refused.json().message).toContain('₹7,600');
    expect((await close(w.owner, { acknowledgePaise: 1 })).json().code).toBe('WO_FINAL_ACK');
    ok(await close(w.owner, { acknowledgePaise: 760_000 }));
  });
});
