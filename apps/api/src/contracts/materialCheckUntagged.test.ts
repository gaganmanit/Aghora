import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { materialCheck } from './materialCheck.js';
import { stockMovements } from '../db/schema/procurement.js';
import { dailyReports, dprMaterials } from '../db/schema/site.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

// Pass 9 re-review N-3, the owner's ruling: the stock record is the truth where it exists. An issue
// that named no contractor (every issue before 0051, and "direct work" issues since) that a posted
// daily report gave to a contractor still counts. Material check = issues tagged to the contractor
// less their returns, plus what posted reports gave the contractor beyond those tagged issues, up
// to what untagged issues put on site. No bag is counted twice.
let w: BillWorld;
let dprId: string;
let line = 0;
let n = 0;
const TODAY = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

/** A material of its own for each case, with 500 in site stock. */
async function material() {
  n += 1;
  const id = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: `N3-${n}`, name: `Fictional cement lot ${n}`, category: 'material', uom: 'bag', gstBps: 1800 }), 201).id as string;
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: id, date: '2026-12-01', type: 'GRN_IN', qty: '500', unitCostPaise: 38_000, valuePaise: 19_000_000, sourceType: 'test', createdBy: w.owner.id,
  });
  return id;
}
async function scenario(item: string, name: string, pan: string) {
  const v = await contractor(w, name, pan);
  const norm = ok(await call(w.app, w.manager, 'POST', '/api/norms', { name: `${name} cement`, activityUom: 'cum', itemId: item, qtyPerUnit: '8', tolerancePct: 3 }), 201).id;
  const wo = await issuedWorkOrder(w, v, `${name} slab`, { normId: norm });
  return { v, wo, item };
}
const issue = async (item: string, qty: string, contractorId?: string) =>
  ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: item, date: TODAY, qty, ...(contractorId ? { contractorId } : {}) }), 201) as { id: string };
/** A row of the day's posted report: `qty` of the material given to the contractor. */
const reported = (s: { v: string; wo: { id: string }; item: string }, qty: string, workOrderId: string | null = s.wo.id) =>
  w.db.insert(dprMaterials).values({ dprId, lineNo: ++line, itemId: s.item, qty, contractorId: s.v, workOrderId });
const issuedOf = async (s: { v: string; wo: { id: string }; item: string }) =>
  (await materialCheck(w.db, { id: s.wo.id, projectId: w.projectId, contractorId: s.v }, TODAY)).find((r) => r.itemId === s.item)!.issuedQtyToDate;

beforeAll(async () => {
  w = await billWorld();
  const [d] = await w.db.insert(dailyReports).values({ docNo: 'DPR/N3/1', projectId: w.projectId, reportDate: TODAY, weather: 'clear', status: 'posted', createdBy: w.supervisor.id }).returning();
  dprId = d!.id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('material given from issues that named no contractor', () => {
  it('the reviewer\'s probe: 40 bags issued to direct work and given to V on WO-1 by the report count 40', async () => {
    const s = await scenario(await material(), 'Verma Constructions (fictional)', 'ABCPV1234K');
    await issue(s.item, '40');
    await reported(s, '40');
    expect(await issuedOf(s)).toBe('40.000');
  });

  it('a tagged issue also written in the daily report counts once', async () => {
    const s = await scenario(await material(), 'Gupta Builders (fictional)', 'ABCPG1234K');
    await issue(s.item, '40', s.v);
    await reported(s, '40');
    expect(await issuedOf(s)).toBe('40.000');
  });

  it('a return takes off only the tagged part', async () => {
    const s = await scenario(await material(), 'Mishra Masonry (fictional)', 'ABCPM1234K');
    await issue(s.item, '30');
    const tagged = await issue(s.item, '20', s.v);
    await reported(s, '50');
    ok(await call(w.app, w.supervisor, 'POST', `/api/stock/issues/${tagged.id}/return`, { qty: '5', reason: 'Unused after the pour', date: TODAY }), 201);
    // 20 tagged less 5 returned, and the 30 from the untagged issue: 45. The report's 50 is not reduced again.
    expect(await issuedOf(s)).toBe('45.000');
  });

  it('a report that writes more than untagged issues put on site counts no more than they did', async () => {
    const s = await scenario(await material(), 'Sharma Works (fictional)', 'ABCPS1234K');
    await issue(s.item, '10');
    await issue(s.item, '20', s.v);
    await reported(s, '60');
    expect(await issuedOf(s)).toBe('30.000');
  });

  it('with no untagged issue the stock record alone counts, as before', async () => {
    const s = await scenario(await material(), 'Yadav Civil (fictional)', 'ABCPY1234K');
    await issue(s.item, '20', s.v);
    await reported(s, '35');
    expect(await issuedOf(s)).toBe('20.000');
  });

  it('a report row that names no order still counts when the contractor has one order', async () => {
    const s = await scenario(await material(), 'Khan Interiors (fictional)', 'ABCPK1234K');
    await issue(s.item, '12');
    await reported(s, '12', null);
    const [row] = (await materialCheck(w.db, { id: s.wo.id, projectId: w.projectId, contractorId: s.v }, TODAY)).filter((r) => r.itemId === s.item);
    expect(row).toMatchObject({ issuedQtyToDate: '12.000', unassignedQty: '12.000', orderCount: 1 });
  });
});
