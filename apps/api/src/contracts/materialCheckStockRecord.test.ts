import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { materialCheck } from './materialCheck.js';
import { stockMovements } from '../db/schema/procurement.js';
import { dailyReports, dprMaterials } from '../db/schema/site.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

// Pass 9 review I-5, the owner's ruling: the stock record (issues less returns) is the true count
// of material given to a contractor. The daily report pre-fills the net, and the material check
// never takes a return off twice, whether the supervisor keeps the pre-filled net or types it.
let w: BillWorld;
let cement: string;
let dprNo = 0;
const TODAY = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
let dprId: string | null = null;
/** The day's one posted report, with a material row per contractor. */
async function postedReport(projectId: string, contractorId: string, workOrderId: string, qty: string) {
  if (!dprId) {
    const [d] = await w.db.insert(dailyReports).values({ docNo: 'DPR/I5/1', projectId, reportDate: TODAY, weather: 'clear', status: 'posted', createdBy: w.supervisor.id }).returning();
    dprId = d!.id;
  }
  await w.db.insert(dprMaterials).values({ dprId, lineNo: ++dprNo, itemId: cement, qty, contractorId, workOrderId });
}
async function scenario(name: string, pan: string) {
  const v = await contractor(w, name, pan);
  const norm = ok(await call(w.app, w.manager, 'POST', '/api/norms', { name: `${name} cement`, activityUom: 'cum', itemId: cement, qtyPerUnit: '8', tolerancePct: 3 }), 201).id;
  const wo = await issuedWorkOrder(w, v, `${name} slab`, { normId: norm });
  const issue = ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '20', contractorId: v }), 201);
  ok(await call(w.app, w.supervisor, 'POST', `/api/stock/issues/${issue.id}/return`, { qty: '8', reason: 'Unused after the pour', date: TODAY }), 201);
  return { v, wo };
}
const issuedOf = async (s: { v: string; wo: { id: string } }) => (await materialCheck(w.db, { id: s.wo.id, projectId: w.projectId, contractorId: s.v }, TODAY))[0]!.issuedQtyToDate;

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Fictional cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '500', unitCostPaise: 38_000, valuePaise: 19_000_000, sourceType: 'test', createdBy: w.owner.id,
  });
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('20 bags issued and 8 returned the same day', () => {
  it('the daily report pre-fills the net, with what was issued and returned', async () => {
    const s = await scenario('Verma Constructions (fictional)', 'ABCPV1234K');
    const ctx = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/dpr-context/${TODAY}`));
    expect(ctx.issuedByContractor).toEqual([
      { itemId: cement, contractorId: s.v, workOrderId: s.wo.id, workOrderNo: s.wo.docNo, qty: '12.000', issuedQty: '20.000', returnedQty: '8.000' },
    ]);
    expect(ctx.issued).toEqual([expect.objectContaining({ itemId: cement, qty: '12.000', issuedQty: '20.000', returnedQty: '8.000' })]);
  });

  it('untouched pre-fill: the report says 12 and the check counts 12', async () => {
    const s = await scenario('Gupta Builders (fictional)', 'ABCPG1234K');
    await postedReport(w.projectId, s.v, s.wo.id, '12');
    expect(await issuedOf(s)).toBe('12.000');
  });

  it('corrected net: a report typed as 12 by hand is not reduced to 4', async () => {
    const s = await scenario('Mishra Masonry (fictional)', 'ABCPM1234K');
    await postedReport(w.projectId, s.v, s.wo.id, '12');
    expect(await issuedOf(s)).toBe('12.000');
  });

  it('a report that kept the gross figure does not change the count either', async () => {
    const s = await scenario('Sharma Works (fictional)', 'ABCPS1234K');
    await postedReport(w.projectId, s.v, s.wo.id, '20');
    expect(await issuedOf(s)).toBe('12.000');
  });

  it('material issued but missing from every report still counts', async () => {
    const s = await scenario('Yadav Civil (fictional)', 'ABCPY1234K');
    expect(await issuedOf(s)).toBe('12.000');
  });
});
