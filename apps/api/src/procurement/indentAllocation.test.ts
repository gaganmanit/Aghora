import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { writeIndent } from '../test/indent.js';

let w: BillWorld;
let itemId: string;
const date = todayIst();
const ratePaise = 10_000;
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const read = (res: { statusCode: number; body: string; json(): any }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return res.json(); };
beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  itemId = read(await go(w.accountant, 'POST', '/api/items', { code: 'ALLOCATION-TEST', name: 'Fictional fractional material', category: 'material', uom: 'kg', gstBps: 1800 }), 201).id;
  read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId, ratePaise, gstBps: 1800, preferredRank: 1, validFrom: date }), 201);
});
afterAll(async () => { await w?.ctx.close(); });
async function indent(qty: string) {
  const row = read(await go(w.supervisor, 'POST', '/api/indents', { projectId: w.projectId, requiredBy: date, lines: [{ itemId, qty }] }), 201);
  read(await writeIndent(w, row));
  return read(await go(w.manager, 'POST', '/api/indents/' + row.id + '/approve', {}));
}
async function order(indentLineId: string, qty: string, stage: 'draft' | 'submitted' | 'verified' | 'posted' = 'posted') {
  let row = read(await go(w.accountant, 'POST', '/api/purchase-orders', {
    projectId: w.projectId, vendorId: w.vendorId, poDate: date,
    lines: [{ itemId, qty, ratePaise, gstBps: 1800, indentLineId }],
  }), 201);
  if (stage === 'draft') return row;
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    row = read(await go(actor, 'POST', '/api/purchase-orders/' + row.id + '/' + action, {}));
    if ((stage === 'submitted' && action === 'submit') || (stage === 'verified' && action === 'verify')) break;
  }
  return row;
}
async function receive(po: { id: string; lines: { id: string }[] }, gross: string, rejected = '0') {
  const row = read(await go(w.supervisor, 'POST', '/api/grns', {
    purchaseOrderId: po.id, grnDate: date, challanNo: 'FICTIONAL',
    lines: [{ poLineId: po.lines[0]!.id, receivedQty: gross, rejectedQty: rejected, rejectReason: rejected === '0' ? null : 'Fictional wet material' }],
  }), 201);
  return read(await go(w.supervisor, 'POST', '/api/grns/' + row.id + '/submit', {}));
}
const detail = (id: string) => go(w.accountant, 'GET', '/api/indents/' + id).then(r => read(r));
const close = (id: string) => go(w.manager, 'POST', '/api/purchase-orders/' + id + '/short-close', { reason: 'Fictional balance will not be delivered' }).then(r => read(r));

describe('Indent quantities after short-close', () => {
  it('releases the undelivered fractional quantity without changing stock or billable receipts', async () => {
    const ind = await indent('100.001');
    const po = await order(ind.lines[0].id, '100.001');
    await receive(po, '61.003', '1.001');
    expect((await detail(ind.id)).lines[0].orderedQty).toBe('100.001');
    const stock = read(await go(w.accountant, 'GET', '/api/stock/balances?projectId=' + w.projectId));
    const billable = read(await go(w.accountant, 'GET', '/api/purchase-orders/' + po.id + '/billable'));
    expect(billable.lines[0]).toMatchObject({ receivedQty: '60.002', billableQty: '60.002' });
    await close(po.id);
    expect(await detail(ind.id)).toMatchObject({ orderStatus: 'partial', lines: [{ orderedQty: '60.002', qty: '100.001' }] });
    expect(read(await go(w.accountant, 'GET', '/api/stock/balances?projectId=' + w.projectId))).toEqual(stock);
    expect(read(await go(w.accountant, 'GET', '/api/purchase-orders/' + po.id + '/billable'))).toEqual(billable);
    const remaining = await order(ind.lines[0].id, '39.999', 'draft');
    expect((await detail(ind.id)).orderStatus).toBe('ordered');
    read(await go(w.accountant, 'POST', '/api/purchase-orders/' + remaining.id + '/discard', {}));
    expect((await detail(ind.id)).lines[0].orderedQty).toBe('60.002');
  });
  it('sums different live order states and accepted short-closed quantities without cancelled orders', async () => {
    const ind = await indent('20.005');
    await order(ind.lines[0].id, '5.125', 'draft');
    await order(ind.lines[0].id, '2.333', 'submitted');
    await order(ind.lines[0].id, '1.001', 'verified');
    const posted = await order(ind.lines[0].id, '10.001');
    await receive(posted, '6.789', '0.456');
    await close(posted.id);
    const cancelled = await order(ind.lines[0].id, '1.111');
    read(await go(w.manager, 'POST', '/api/purchase-orders/' + cancelled.id + '/cancel', { comment: 'Fictional duplicate order' }));
    const other = await indent('30');
    await order(other.lines[0].id, '29', 'draft');
    expect((await detail(ind.id)).lines[0].orderedQty).toBe('14.792');
    const list = read(await go(w.accountant, 'GET', '/api/indents'));
    expect(list.find((r: { id: string }) => r.id === ind.id).orderStatus).toBe('partial');
    expect((await detail(other.id)).lines[0].orderedQty).toBe('29.000');
  });
  it('releases a fully rejected or never-delivered order and keeps the linked history', async () => {
    const ind = await indent('10');
    const rejected = await order(ind.lines[0].id, '10');
    await receive(rejected, '4.250', '4.250');
    await close(rejected.id);
    const empty = await order(ind.lines[0].id, '3.750');
    await close(empty.id);
    const current = await detail(ind.id);
    expect(current).toMatchObject({ orderStatus: 'none', lines: [{ orderedQty: '0.000' }] });
    expect(current.orders.map((r: { id: string }) => r.id).sort()).toEqual([rejected.id, empty.id].sort());
    const po = read(await go(w.accountant, 'GET', '/api/purchase-orders/' + rejected.id));
    expect(po.lines[0]).toMatchObject({ receivedQty: '0.000', rejectedQty: '4.250' });
    expect(po.receiptStatus).toBe('short_closed');
  });
  it('recalculates accepted allocation after cancelling a receipt while keeping the order short-closed', async () => {
    const ind = await indent('10.001');
    const po = await order(ind.lines[0].id, '10.001');
    const first = await receive(po, '2.500', '0.125');
    await receive(po, '3.000', '0.250');
    await close(po.id);
    expect((await detail(ind.id)).lines[0].orderedQty).toBe('5.125');
    read(await go(w.owner, 'POST', '/api/grns/' + first.id + '/cancel', { reason: 'Fictional receipt entered twice', date }));
    expect((await detail(ind.id)).lines[0].orderedQty).toBe('2.750');
    expect(read(await go(w.accountant, 'GET', '/api/purchase-orders/' + po.id))).toMatchObject({ receiptStatus: 'short_closed', lines: [{ receivedQty: '2.750', rejectedQty: '0.250' }] });
    expect(read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: date, lines: [{ poLineId: po.lines[0].id, receivedQty: '1' }] }), 409).code).toBe('PO_NOT_OPEN');
  });
});
