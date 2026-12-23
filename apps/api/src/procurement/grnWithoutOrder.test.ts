import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { grns, stockMovements } from '../db/schema/procurement.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 9, 1.5: a delivery recorded at site with no order waits for the office's order. */
let w: BillWorld;
let sand: string;
let sandSupplier: string;
const today = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);

beforeAll(async () => {
  w = await billWorld();
  const [v] = await w.db
    .insert(parties)
    .values({ type: 'vendor', name: 'Narmada Sand Suppliers (fictional)', stateCode: '23', verificationStatus: 'verified', phone: '9826012345' })
    .returning({ id: parties.id });
  sandSupplier = v!.id;
  sand = ok(await go(w.accountant, 'POST', '/api/items', { code: 'SAND-R', name: 'River sand (fictional)', category: 'material', uom: 'brass', gstBps: 500 }), 201).id;
  ok(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: sandSupplier, itemId: sand, ratePaise: 420_000, gstBps: 500, preferredRank: 1, validFrom: today }), 201);
});
afterAll(async () => {
  await w?.ctx.close();
});

const delivery = (over: Record<string, unknown> = {}) => ({
  withoutOrder: true,
  projectId: w.projectId,
  vendorId: sandSupplier,
  grnDate: today,
  challanNo: 'CH-771',
  vehicleNo: 'mp04 ab 1234',
  lines: [{ itemId: sand, qtyReceived: '3' }],
  ...over,
});

async function waitingDelivery() {
  return ok(await go(w.supervisor, 'POST', '/api/grns', delivery()), 201);
}

async function orderFrom(grnId: string) {
  return go(w.accountant, 'POST', '/api/purchase-orders', {
    vendorId: sandSupplier, projectId: w.projectId, poDate: today, fromGrnId: grnId,
    lines: [{ itemId: sand, qty: '3', ratePaise: 420_000, gstBps: 500 }],
  });
}

async function approve(poId: string) {
  let po;
  for (const [actor, verb] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) po = ok(await go(actor, 'POST', `/api/purchase-orders/${poId}/${verb}`, {}));
  return po;
}

describe('delivery without an order', () => {
  it("supervisor saves a delivery with no order", async () => {
    const g = await waitingDelivery();
    expect(g).toMatchObject({ purchaseOrderId: null, status: 'draft', waitingForOrder: true, vendorName: 'Narmada Sand Suppliers (fictional)', vehicleNo: 'MP04 AB 1234' });
    expect(g.lines).toEqual([expect.objectContaining({ itemId: sand, receivedQty: '3.000', poLineId: null, unit: 'brass' })]);
    expect(JSON.stringify(g)).not.toMatch(/rate|Paise/i);
    // Photos attach as for any delivery.
    ok(await upload(w.app, w.supervisor, { docType: 'grn', docId: g.id }, { filename: 'challan.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    // The office sees it waiting.
    const waiting = ok(await go(w.accountant, 'GET', '/api/grns?waitingForOrder=true'));
    expect(waiting.map((x: { id: string }) => x.id)).toContain(g.id);
  });

  it('only active suppliers and the supervisor\'s own sites', async () => {
    ok(await go(w.supervisor, 'POST', '/api/grns', delivery({ projectId: w.otherProjectId })), 403);
    expect(ok(await go(w.supervisor, 'POST', '/api/grns', delivery({ vendorId: w.contractorId })), 422).code).toBe('BAD_PARTY');
  });

  it('it cannot be posted', async () => {
    const g = await waitingDelivery();
    expect(ok(await go(w.supervisor, 'POST', `/api/grns/${g.id}/submit`, {}), 409).code).toBe('GRN_NEEDS_ORDER');
  });

  it('the order made from it links it on approval', async () => {
    const g = await waitingDelivery();
    const po = ok(await orderFrom(g.id), 201);
    expect(po.fromGrnId).toBe(g.id);
    // Not linked until the order is approved.
    expect(ok(await go(w.accountant, 'GET', `/api/grns/${g.id}`)).purchaseOrderId).toBeNull();
    expect(ok(await go(w.accountant, 'GET', '/api/grns?waitingForOrder=true')).find((x: { id: string }) => x.id === g.id)).toMatchObject({ orderId: po.id });
    const issued = await approve(po.id);
    const linked = ok(await go(w.accountant, 'GET', `/api/grns/${g.id}`));
    expect(linked).toMatchObject({ purchaseOrderId: po.id, waitingForOrder: false, status: 'draft' });
    expect(linked.lines[0].poLineId).toBe(issued.lines[0].id);
    const posted = ok(await go(w.supervisor, 'POST', `/api/grns/${g.id}/submit`, {}));
    expect(posted.status).toBe('posted');
    const moves = await w.db.select().from(stockMovements).where(eq(stockMovements.sourceId, g.id));
    expect(moves).toEqual([expect.objectContaining({ itemId: sand, qty: '3.000', valuePaise: 1_260_000, type: 'GRN_IN' })]);
  });

  it('one live order per delivery', async () => {
    const g = await waitingDelivery();
    const first = ok(await orderFrom(g.id), 201);
    expect(ok(await orderFrom(g.id), 409).code).toBe('GRN_ALREADY_ORDERED');
    // Discarding the order leaves the delivery waiting, and a new order can be made.
    ok(await go(w.accountant, 'POST', `/api/purchase-orders/${first.id}/discard`, {}));
    expect(ok(await go(w.accountant, 'GET', `/api/grns/${g.id}`)).purchaseOrderId).toBeNull();
    ok(await orderFrom(g.id), 201);
  });

  it('the order must match the delivery', async () => {
    const g = await waitingDelivery();
    const res = await go(w.accountant, 'POST', '/api/purchase-orders', {
      vendorId: w.vendorId, projectId: w.projectId, poDate: today, fromGrnId: g.id, lines: [{ itemId: sand, qty: '3', ratePaise: 420_000, gstBps: 500 }],
    });
    expect(ok(res, 422).code).toBe('GRN_ORDER_NOT_FROM_DELIVERY');
  });

  it('database refuses a posted delivery with no order', async () => {
    const g = await waitingDelivery();
    const err = await w.db.execute(sql`update grns set status = 'posted', doc_no = 'GRN/26-27/99999' where id = ${g.id}`).then(
      () => null,
      (e: { cause?: { constraint?: string } }) => e.cause?.constraint,
    );
    expect(err).toBe('grns_order_needed_check');
    expect((await w.db.select({ s: grns.status }).from(grns).where(eq(grns.id, g.id)))[0]!.s).toBe('draft');
  });

  it('a waiting delivery can be discarded by its maker', async () => {
    const g = await waitingDelivery();
    expect(ok(await go(w.supervisor, 'POST', `/api/grns/${g.id}/discard`, {})).status).toBe('cancelled');
  });

  it('review M-9: once an order is made from it, the delivery cannot be dated before the order', async () => {
    const g = await waitingDelivery();
    const po = ok(await orderFrom(g.id), 201);
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const refused = ok(await go(w.supervisor, 'PATCH', `/api/grns/${g.id}`, { grnDate: yesterday }), 422);
    expect(refused).toMatchObject({ code: 'GRN_DATE_BEFORE_ORDER', message: `An order dated ${today} was made from this delivery. Date the delivery on or after the order's date.` });
    // Other details can still be corrected.
    ok(await go(w.supervisor, 'PATCH', `/api/grns/${g.id}`, { challanNo: 'CH-772' }));
    // And if the date moved anyway (an older edit), approval of the order does not link it.
    await w.db.update(grns).set({ grnDate: yesterday }).where(eq(grns.id, g.id));
    for (const [actor, verb] of [[w.accountant, 'submit'], [w.manager, 'verify']] as const) ok(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${verb}`, {}));
    expect(ok(await go(w.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}), 422).code).toBe('GRN_ORDER_DATE');
    expect((await w.db.select({ purchaseOrderId: grns.purchaseOrderId }).from(grns).where(eq(grns.id, g.id)))[0]!.purchaseOrderId).toBeNull();
  });
});
