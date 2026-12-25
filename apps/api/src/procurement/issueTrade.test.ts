import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { materialNorms } from '../db/schema/contracts.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { tradeRateNorms, tradeRates } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, refused, worksJob } from '../works/billFixture.js';
import { materialCostByTrade } from './stock.js';

/** Pass 12, 3.7: the trade of a stock issue on a works job. Fictional names and rates. */
let w: VoucherWorld;
let projectId: string;
let putty: string;
let tiles: string;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const issue = (itemId: string, qty: string, trade?: string | null, user: Signed = w.manager) =>
  go(user, 'POST', '/api/stock/issues', { projectId, itemId, date: today, qty, ...(trade !== undefined ? { trade } : {}), requestId: randomUUID(), expectedOperatorId: user.id });

async function item(code: string, name: string, uom: string) {
  const [r] = await w.db.insert(items).values({ code, name, category: 'material', uom, gstBps: 1800 }).returning({ id: items.id });
  return r!.id;
}

/** The project's material cost in the books: 5100 Materials, debit less credit. */
async function booksMaterialCost(pid: string) {
  const r = await w.db.execute<{ n: string }>(sql`
    select coalesce(sum(l.debit_paise - l.credit_paise), 0)::text as n
    from journal_lines l join accounts a on a.id = l.account_id
    where a.code = '5100' and l.project_id = ${pid}`);
  return Number(r.rows[0]!.n);
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  projectId = (await worksJob(w)).booking.projectId;
  putty = await item('PUTTY-IT', 'Wall putty (fictional)', 'kg');
  tiles = await item('TILE-IT', 'Floor tiles (fictional)', 'box');
  for (const [itemId, qty, unit] of [[putty, '100', 4_000], [tiles, '50', 90_000]] as const) {
    await w.db.insert(stockMovements).values({ projectId, itemId, date: '2026-12-01', type: 'GRN_IN', qty, unitCostPaise: unit, valuePaise: Number(qty) * unit, sourceType: 'test', createdBy: w.owner.id });
  }
  // Putty is in the norms of a painting list line only.
  const [rate] = await w.db.insert(tradeRates).values({ trade: 'painting', description: 'Putty and two coats (IT)', unit: 'sqft', sellRatePaise: 2_000, createdBy: w.owner.id, updatedBy: w.owner.id }).returning({ id: tradeRates.id });
  const [n] = await w.db.insert(materialNorms).values({ name: 'Putty per sq ft (IT)', activityUom: 'sqft', itemId: putty, qtyPerUnit: '0.1', createdBy: w.owner.id }).returning({ id: materialNorms.id });
  await w.db.insert(tradeRateNorms).values({ tradeRateId: rate!.id, normId: n!.id, createdBy: w.owner.id });
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("the trade of a stock issue (3.7)", () => {
  it("issues to two trades show separately, and the three rows add up to the project's material cost", async () => {
    const a = ok(await issue(putty, '10', 'painting'), 201);
    expect(a.trade).toBe('painting');
    ok(await issue(tiles, '2', 'flooring_tiling'), 201);
    ok(await issue(putty, '5', null), 201);
    const rows = await materialCostByTrade(w.db, projectId);
    expect(rows).toEqual([
      { trade: 'flooring_tiling', label: 'Flooring and tiling', paise: 180_000 },
      { trade: 'painting', label: 'Painting', paise: 40_000 },
      { trade: null, label: 'Not assigned', paise: 20_000 },
    ]);
    expect(rows.reduce((s, r) => s + r.paise, 0)).toBe(await booksMaterialCost(projectId));
  });

  it("a return keeps the issue's trade", async () => {
    const a = ok(await issue(putty, '8', 'painting'), 201);
    const back = ok(await go(w.manager, 'POST', `/api/stock/issues/${a.id}/return`, { qty: '3', date: today, reason: 'Left over after the coat' }), 201);
    expect(back).toMatchObject({ type: 'RETURN', trade: 'painting' });
    const painting = (await materialCostByTrade(w.db, projectId)).find((r) => r.trade === 'painting')!;
    expect(painting.paise).toBe(40_000 + 20_000);
    expect((await materialCostByTrade(w.db, projectId)).reduce((s, r) => s + r.paise, 0)).toBe(await booksMaterialCost(projectId));
  });

  it('a trade not on the job is refused', async () => {
    refused(await issue(putty, '1', 'rcc'), 422, 'TRADE_NOT_ON_JOB');
    // A site with no works job takes no trade at all.
    const res = await go(w.manager, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: putty, date: today, qty: '1', trade: 'painting' });
    refused(res, 422, 'TRADE_NOT_ON_JOB');
  });

  it("offers the job's trades and pre-picks the one whose norms hold the item", async () => {
    const o = ok(await go(w.supervisor, 'GET', `/api/stock/issue-trades?projectId=${projectId}&itemId=${putty}`));
    expect(o.trades.map((t: { trade: string }) => t.trade)).toEqual(['flooring_tiling', 'painting']);
    expect(o.suggested).toBe('painting');
    const none = ok(await go(w.supervisor, 'GET', `/api/stock/issue-trades?projectId=${projectId}&itemId=${tiles}`));
    expect(none.suggested).toBeNull();
  });
});
