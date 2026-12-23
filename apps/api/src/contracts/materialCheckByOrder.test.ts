import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { workOrders } from '../db/schema/contracts.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

/** Pass 8, 3.4 (Pass 7 I-8): the material check splits by work order; closed orders drop out. */
let w: BillWorld;
let cement: string;
let norm: string;
let gupta: string;
let wo1: Awaited<ReturnType<typeof issuedWorkOrder>>;
let wo2: Awaited<ReturnType<typeof issuedWorkOrder>>;
const TODAY = todayIst();

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const act = (u: BillWorld['owner'], path: string, id: string, action: string) => call(w.app, u, 'POST', `/api/${path}/${id}/${action}`, {});

async function verifiedMb(woId: string, woItemId: string, date: string, length: string) {
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', {
    workOrderId: woId, mbDate: date, lines: [{ woItemId, location: 'Slab', description: 'Slab', nos: '1', length, breadth: '1', height: '1' }],
  }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
  ok(await act(w.manager, 'measurements', mb.id, 'approve'));
}

/**
 * `qty` bags of cement given to the contractor from site stock, for `workOrderId` (null: no order
 * named). Pass 9 review I-5: the stock record is what the material check counts.
 */
async function cementUsed(date: string, qty: string, workOrderId: string | null, contractorId = gupta) {
  const milli = Math.round(Number(qty) * 1000);
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date, type: 'ISSUE', qty: (-milli / 1000).toFixed(3), unitCostPaise: 38_000, valuePaise: -Math.round((milli * 38_000) / 1000),
    sourceType: 'issue', contractorId, workOrderId, createdBy: w.supervisor.id,
  });
}

const check = async (woId: string) => ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${woId}/ra-preview?billDate=${TODAY}`)).materialCheck;

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  norm = ok(await call(w.app, w.manager, 'POST', '/api/norms', { name: 'RCC M20 cement', activityUom: 'cum', itemId: cement, qtyPerUnit: '8', tolerancePct: 3 }), 201).id;
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'ISSUE', qty: '-500', unitCostPaise: 38_000, valuePaise: -19_000_000, sourceType: 'test', createdBy: w.owner.id,
  });
  gupta = await contractor(w, 'Gupta Builders', 'ABCPG1234K');
  wo1 = await issuedWorkOrder(w, gupta, 'RCC slab', { normId: norm });
  wo2 = await issuedWorkOrder(w, gupta, 'RCC plinth', { normId: norm });
  await verifiedMb(wo1.id, wo1.itemId, '2026-12-10', '25');
  await verifiedMb(wo2.id, wo2.itemId, '2026-12-10', '10');
  await cementUsed('2026-12-11', '218', wo1.id);
  await cementUsed('2026-12-12', '100', wo2.id);
}, 90_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('material check per work order', () => {
  it('split by order suggests the excess', async () => {
    const [row, ...rest] = await check(wo1.id);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      measuredQtyToDate: '25.000', expectedQty: '200.000', allowedQty: '206.000', issuedQtyToDate: '218.000',
      excessQty: '12.000', avgRatePaise: 38_000, excessValuePaise: 456_000, suggestedPaise: 456_000, orderCount: 2, unassignedQty: '0.000',
    });
    // The other order is judged on its own: 80 expected, 82.4 allowed, 100 issued.
    const [two] = await check(wo2.id);
    expect(two).toMatchObject({ expectedQty: '80.000', allowedQty: '82.400', issuedQtyToDate: '100.000', excessQty: '17.600', suggestedPaise: 668_800, orderCount: 2 });
  });

  it('unassigned issues fall back to the total', async () => {
    await cementUsed('2026-12-13', '5', null);
    const [row] = await check(wo1.id);
    // The Pass 7 contractor total: 280 expected, 288.4 allowed, 323 issued in all.
    expect(row).toMatchObject({ unassignedQty: '5.000', suggestedPaise: 0, expectedQty: '280.000', allowedQty: '288.400', issuedQtyToDate: '323.000', orderCount: 2 });
    // A row from before the earliest order date is not counted as unassigned.
  });

  it('closed order without later issues is not counted', async () => {
    const mishra = await contractor(w, 'Mishra Masonry', 'ABCPM1234K');
    const a = await issuedWorkOrder(w, mishra, 'RCC first floor', { normId: norm });
    const b = await issuedWorkOrder(w, mishra, 'RCC footings', { normId: norm });
    await verifiedMb(a.id, a.itemId, '2026-12-10', '25');
    await cementUsed('2026-11-20', '50', b.id, mishra);
    await w.db.update(workOrders).set({ workStatus: 'closed', closeReason: 'Footings done', closedAt: new Date('2026-12-01T10:00:00+05:30') }).where(eq(workOrders.id, b.id));
    await cementUsed('2026-12-14', '218', a.id, mishra);
    const [row] = await check(a.id);
    expect(row).toMatchObject({ orderCount: 1, expectedQty: '200.000', issuedQtyToDate: '218.000', suggestedPaise: 456_000 });
    // Material given against the closed order after it closed brings it back into the count.
    await cementUsed('2026-12-15', '3', b.id, mishra);
    expect((await check(a.id))[0]).toMatchObject({ orderCount: 2, suggestedPaise: 456_000 });
  });
});
