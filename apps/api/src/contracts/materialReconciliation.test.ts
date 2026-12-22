import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { dailyReports, dprMaterials } from '../db/schema/site.js';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
let cement: string;
let norm: string;
let dprNo = 0;
const TODAY = todayIst();

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const act = (u: BillWorld['owner'], path: string, id: string, action: string) => call(w.app, u, 'POST', `/api/${path}/${id}/${action}`, {});

/** An issued order for a new contractor (or another order for `existing`): RCC (cement norm) and shuttering (no norm). */
async function order(name: string, pan: string, existing?: { contractorId: string; cardId: string }) {
  const contractorId = existing?.contractorId ?? ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name, pan, profile: { model: 'labour_only' } }), 201).id;
  const card = existing ? ok(await call(w.app, w.accountant, 'GET', `/api/rate-cards/${existing.cardId}`)) : ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId,
    title: 'Labour rates',
    validFrom: '2026-11-01',
    items: [
      { description: 'RCC M20 labour', uom: 'cum', measureType: 'volume', ratePaise: 150_000, gstBps: 0, normId: norm },
      { description: 'Shuttering labour', uom: 'sqm', measureType: 'area', ratePaise: 20_000, gstBps: 0 },
    ],
  }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'RCC', woDate: '2026-11-15', retentionBps: 0,
    items: [{ rateItemId: card.items[0].id, qty: '100' }, { rateItemId: card.items[1].id, qty: '500' }],
  }), 201);
  ok(await act(w.accountant, 'work-orders', wo.id, 'submit'));
  ok(await act(w.manager, 'work-orders', wo.id, 'verify'));
  const issued = ok(await act(w.owner, 'work-orders', wo.id, 'approve'));
  return { contractorId, cardId: card.id as string, woId: wo.id as string, rcc: issued.items[0].id as string, shutter: issued.items[1].id as string };
}

async function verifiedMb(woId: string, date: string, lines: unknown[]) {
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: woId, mbDate: date, lines }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
  return ok(await act(w.manager, 'measurements', mb.id, 'approve'));
}

/** A posted daily report that allocates `qty` bags of cement to the contractor. */
async function cementUsed(date: string, contractorId: string, qty: string) {
  const [d] = await w.db
    .insert(dailyReports)
    .values({ docNo: `DPR/TEST/${++dprNo}`, projectId: w.projectId, reportDate: date, weather: 'clear', status: 'posted', createdBy: w.supervisor.id })
    .returning();
  await w.db.insert(dprMaterials).values({ dprId: d!.id, lineNo: 1, itemId: cement, qty, contractorId });
}

const check = async (woId: string) => ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${woId}/ra-preview?billDate=${TODAY}`)).materialCheck;

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  norm = ok(await call(w.app, w.manager, 'POST', '/api/norms', { name: 'RCC M20 cement', activityUom: 'cum', itemId: cement, qtyPerUnit: '8', tolerancePct: 3 }), 201).id;
  // Cement issued from site stock at ₹380 a bag.
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'ISSUE', qty: '-500', unitCostPaise: 38_000, valuePaise: -19_000_000, sourceType: 'test', createdBy: w.owner.id,
  });
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('material against the norm on the running bill', () => {
  let a: Awaited<ReturnType<typeof order>>;

  it('12 bags over the allowance', async () => {
    a = await order('Sharma RCC Works', 'ABCPS1234K');
    await verifiedMb(a.woId, '2026-12-10', [{ woItemId: a.rcc, location: 'Slab 1', description: 'First floor slab', nos: '1', length: '25', breadth: '1', height: '1' }]);
    await cementUsed('2026-12-08', a.contractorId, '120');
    await cementUsed('2026-12-09', a.contractorId, '98');
    const [row, ...rest] = await check(a.woId);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      itemId: cement,
      itemName: 'Cement OPC 53',
      normQtyPerUnit: '8.000',
      tolerancePct: 3,
      measuredQtyToDate: '25.000',
      expectedQty: '200.000',
      allowedQty: '206.000',
      issuedQtyToDate: '218.000',
      excessQty: '12.000',
      avgRatePaise: 38_000,
      excessValuePaise: 456_000,
      deductedBeforePaise: 0,
      suggestedPaise: 456_000,
    });
  });

  it('earlier deduction is not taken twice', async () => {
    const ra = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', {
      workOrderId: a.woId, billDate: TODAY, deductions: [{ kind: 'excess_material', reason: 'Cement over the norm', amountPaise: 200_000 }],
    }), 201);
    ok(await act(w.accountant, 'ra-bills', ra.id, 'submit'));
    ok(await act(w.manager, 'ra-bills', ra.id, 'verify'));
    ok(await act(w.owner, 'ra-bills', ra.id, 'approve'));
    // More work on the line without a norm: the cement picture is unchanged.
    await verifiedMb(a.woId, TODAY, [{ woItemId: a.shutter, location: 'Slab 2', description: 'Shuttering', nos: '1', length: '10', breadth: '1' }]);
    const [row] = await check(a.woId);
    expect(row).toMatchObject({ excessValuePaise: 456_000, deductedBeforePaise: 200_000, suggestedPaise: 256_000 });
  });

  it('a contractor with two orders using the same material: the contractor total, and no automatic deduction', async () => {
    const one = await order('Gupta Builders', 'ABCPG1234K');
    const two = await order('Gupta Builders', 'ABCPG1234K', one);
    await verifiedMb(one.woId, '2026-12-10', [{ woItemId: one.rcc, location: 'Slab 1', description: 'Slab', nos: '1', length: '25', breadth: '1', height: '1' }]);
    await verifiedMb(two.woId, '2026-12-10', [{ woItemId: two.rcc, location: 'Plinth', description: 'Plinth beams', nos: '1', length: '10', breadth: '1', height: '1' }]);
    // 300 bags to the contractor: 200 + 80 expected across both orders, 288.4 allowed.
    await cementUsed('2026-12-12', one.contractorId, '300');
    for (const woId of [one.woId, two.woId]) {
      const [row] = await check(woId);
      expect(row).toMatchObject({
        orderCount: 2, measuredQtyToDate: '35.000', expectedQty: '280.000', allowedQty: '288.400',
        issuedQtyToDate: '300.000', excessQty: '11.600', excessValuePaise: 440_800, suggestedPaise: 0,
      });
    }
  });

  it('a draft bill being edited has its own material check', async () => {
    const d = await order('Mishra Masonry', 'ABCPM1234K');
    await verifiedMb(d.woId, '2026-12-10', [{ woItemId: d.rcc, location: 'Slab 1', description: 'Slab', nos: '1', length: '25', breadth: '1', height: '1' }]);
    await cementUsed('2026-12-13', d.contractorId, '210');
    const before = await check(d.woId);
    expect(before[0]).toMatchObject({ orderCount: 1, excessQty: '4.000', suggestedPaise: 152_000 });
    const ra = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: d.woId, billDate: TODAY, deductions: [] }), 201);
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/ra-bills/${ra.id}/material-check`))).toEqual(before);
    expect((await call(w.app, w.supervisor, 'GET', `/api/ra-bills/${ra.id}/material-check`)).statusCode).toBe(403);
  });

  it('within allowance suggests nothing', async () => {
    const b = await order('Verma Concrete', 'ABCPV1234K');
    await verifiedMb(b.woId, '2026-12-10', [{ woItemId: b.rcc, location: 'Slab 1', description: 'Footings', nos: '1', length: '25', breadth: '1', height: '1' }]);
    await cementUsed('2026-12-11', b.contractorId, '205');
    const [row] = await check(b.woId);
    expect(row).toMatchObject({ issuedQtyToDate: '205.000', excessQty: '0.000', excessValuePaise: 0, suggestedPaise: 0 });
  });
});
