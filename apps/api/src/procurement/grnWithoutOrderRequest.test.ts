import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { grns } from '../db/schema/procurement.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

// Pass 9 review I-4: a delivery without an order, sent twice on a poor network, is saved once.
let w: BillWorld;
let sand: string;
let supplier: string;
const today = todayIst();
const ok = (r: { statusCode: number; body: string }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return JSON.parse(r.body);
};
const delivery = (over: Record<string, unknown> = {}) => ({
  withoutOrder: true, projectId: w.projectId, vendorId: supplier, grnDate: today, challanNo: 'CH-991', lines: [{ itemId: sand, qtyReceived: '3' }], ...over,
});
const waiting = async () => (await w.db.select().from(grns).where(and(eq(grns.vendorId, supplier), isNull(grns.purchaseOrderId)))).length;

beforeAll(async () => {
  w = await billWorld();
  const [v] = await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional Sand Co', stateCode: '23', verificationStatus: 'verified' }).returning({ id: parties.id });
  supplier = v!.id;
  sand = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'SAND-X', name: 'Fictional sand', category: 'material', uom: 'brass', gstBps: 500 }), 201).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('delivery without an order, retried', () => {
  it('the same request id returns the first delivery', async () => {
    const requestId = randomUUID();
    const first = ok(await call(w.app, w.supervisor, 'POST', '/api/grns', delivery({ requestId, expectedOperatorId: w.supervisor.id })), 201);
    const again = ok(await call(w.app, w.supervisor, 'POST', '/api/grns', delivery({ requestId, expectedOperatorId: w.supervisor.id })), 200);
    expect(again.id).toBe(first.id);
    expect(await waiting()).toBe(1);
  });

  it('the same request id with other details is refused', async () => {
    const requestId = randomUUID();
    ok(await call(w.app, w.supervisor, 'POST', '/api/grns', delivery({ requestId, challanNo: 'CH-992' })), 201);
    const res = ok(await call(w.app, w.supervisor, 'POST', '/api/grns', delivery({ requestId, challanNo: 'CH-993' })), 409);
    expect(res.code).toBe('GRN_REQUEST_CHANGED');
    expect(await waiting()).toBe(2);
  });

  it('another login with the screen open is refused', async () => {
    const res = ok(await call(w.app, w.supervisor, 'POST', '/api/grns', delivery({ requestId: randomUUID(), expectedOperatorId: w.manager.id })), 409);
    expect(res.code).toBe('GRN_OPERATOR_CHANGED');
  });
});
