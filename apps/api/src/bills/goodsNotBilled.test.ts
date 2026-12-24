import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { systemAccount } from '../accounting/accounts.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { goodsNotBilled } from './goodsNotBilled.js';

/**
 * Pass 10, 1.2 (research P2, U3): deliveries taken into site stock that no supplier bill has
 * cleared yet, delivery by delivery, valued at the order rate, against the 2170 ledger.
 */
let w: BillWorld;
const today = todayIst();
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
let n = 0;

async function vendor(name: string) {
  const [v] = await w.db.insert(parties).values({ type: 'vendor', name, stateCode: '23', verificationStatus: 'verified' }).returning({ id: parties.id });
  return v!.id;
}
async function item(vendorId: string, name: string, uom: string, ratePaise: number) {
  const it = ok(await go(w.accountant, 'POST', '/api/items', { code: `GNB-${++n}`, name, category: 'material', uom, gstBps: 0 }), 201);
  ok(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId, itemId: it.id, ratePaise, gstBps: 0, preferredRank: 1, validFrom: today }), 201);
  return it.id as string;
}
async function order(vendorId: string, lines: Array<{ itemId: string; qty: string; ratePaise: number }>) {
  let po = ok(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId, projectId: w.projectId, poDate: today, lines: lines.map((l) => ({ ...l, gstBps: 0 })) }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) po = ok(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${action}`, {}));
  return po as { id: string; docNo: string; lines: Array<{ id: string }> };
}
async function deliver(poId: string, lines: Array<{ poLineId: string; receivedQty: string }>) {
  const g = ok(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: poId, grnDate: today, lines }), 201);
  return ok(await go(w.supervisor, 'POST', `/api/grns/${g.id}/submit`, {})) as { id: string; docNo: string };
}
async function billAgainst(vendorId: string, poId: string, billNo: string, lines: Array<{ poLineId: string; qty: string; ratePaise: number }>) {
  const grni = (await systemAccount(w.db, '2170')).id;
  const b = ok(await go(w.accountant, 'POST', '/api/purchase-bills', {
    partyId: vendorId, billNo, billDate: today, projectId: w.projectId, placeOfSupply: '23', purchaseOrderId: poId,
    lines: lines.map((l) => ({ description: 'Fictional material', accountId: grni, qty: l.qty, unit: 'nos', ratePaise: l.ratePaise, gstBps: 0, poLineId: l.poLineId })),
  }), 201);
  ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: b.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await go(u, 'POST', `/api/purchase-bills/${b.id}/${a}`, {}));
}

let cementVendor: string;
let cementPo: { id: string; docNo: string; lines: Array<{ id: string }> };

beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('goods received, not billed', () => {
  it('two deliveries waiting for a bill', async () => {
    cementVendor = await vendor('Shree Cement Traders (fictional)');
    const cement = await item(cementVendor, 'Cement OPC 53 (fictional)', 'bag', 38_000);
    const sand = await item(cementVendor, 'River sand (fictional)', 'brass', 420_000);
    cementPo = await order(cementVendor, [{ itemId: cement, qty: '10', ratePaise: 38_000 }, { itemId: sand, qty: '2', ratePaise: 420_000 }]);
    const d1 = await deliver(cementPo.id, [{ poLineId: cementPo.lines[0]!.id, receivedQty: '10' }]);
    const d2 = await deliver(cementPo.id, [{ poLineId: cementPo.lines[1]!.id, receivedQty: '2' }]);
    const r = await goodsNotBilled(w.db, { asOf: today });
    expect(r.rows.map((x) => [x.grnId, x.valuePaise])).toEqual([[d1.id, 380_000], [d2.id, 840_000]]);
    expect(r.rows[0]).toMatchObject({ grnNo: d1.docNo, vendorId: cementVendor, vendorName: 'Shree Cement Traders (fictional)', purchaseOrderId: cementPo.id, poNo: cementPo.docNo, projectCode: 'P-1', ageDays: 0 });
    expect(r.totalPaise).toBe(1_220_000);
    expect(r.ledgerPaise).toBe(1_220_000);
    expect(r.differencePaise).toBe(0);
  });

  it('billing one removes it', async () => {
    await billAgainst(cementVendor, cementPo.id, 'SCT-1', [{ poLineId: cementPo.lines[0]!.id, qty: '10', ratePaise: 38_000 }]);
    const r = await goodsNotBilled(w.db, { asOf: today });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!.valuePaise).toBe(840_000);
    expect(r.ledgerPaise).toBe(840_000);
  });

  it('part billed shows what is left', async () => {
    const v = await vendor('Verma Cement Depot (fictional)');
    const cement = await item(v, 'Cement PPC (fictional)', 'bag', 38_000);
    const po = await order(v, [{ itemId: cement, qty: '100', ratePaise: 38_000 }]);
    await deliver(po.id, [{ poLineId: po.lines[0]!.id, receivedQty: '60' }]);
    const second = await deliver(po.id, [{ poLineId: po.lines[0]!.id, receivedQty: '40' }]);
    await billAgainst(v, po.id, 'VCD-1', [{ poLineId: po.lines[0]!.id, qty: '60', ratePaise: 38_000 }]);
    const r = await goodsNotBilled(w.db, { asOf: today });
    const mine = r.rows.filter((x) => x.vendorId === v);
    expect(mine).toEqual([expect.objectContaining({ grnId: second.id, valuePaise: 1_520_000 })]);
    expect(r.differencePaise).toBe(0);
  });

  it('waiting for an order has no value', async () => {
    const v = await vendor('Narmada Sand Suppliers (fictional)');
    const sand = await item(v, 'Coarse sand (fictional)', 'brass', 420_000);
    const before = await goodsNotBilled(w.db, { asOf: today });
    ok(await go(w.supervisor, 'POST', '/api/grns', { withoutOrder: true, projectId: w.projectId, vendorId: v, grnDate: today, challanNo: 'CH-9', lines: [{ itemId: sand, qtyReceived: '3' }] }), 201);
    const r = await goodsNotBilled(w.db, { asOf: today });
    expect(r.waitingForOrder).toBe(1);
    expect(r.rows).toHaveLength(before.rows.length);
    expect(r.rows.some((x) => x.vendorId === v)).toBe(false);
  });

  it('the report and its CSV; supervisor cannot read it', async () => {
    const r = ok(await go(w.accountant, 'GET', `/api/reports/goods-not-billed?asOf=${today}`));
    expect(r.totalPaise).toBe(840_000 + 1_520_000);
    const csv = await go(w.accountant, 'GET', `/api/reports/goods-not-billed?asOf=${today}&format=csv`);
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split('\r\n')[0]).toBe('supplier,delivery,date,age_days,site,order,value');
    expect(csv.body).toContain('8400.00');
    expect((await go(w.supervisor, 'GET', `/api/reports/goods-not-billed?asOf=${today}`)).statusCode).toBe(403);
  });
});
