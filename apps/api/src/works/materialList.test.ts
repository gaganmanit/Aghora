import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { materialNorms } from '../db/schema/contracts.js';
import { items } from '../db/schema/procurement.js';
import { tradeRates } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, refused, verifiedSheet, wall, worksJob } from '../test/worksBills.js';

/** Pass 12, 3.6: a material list from the job's lines and the norms of their list lines. Fictional names. */
let w: VoucherWorld;
let tileRate: string;
let paintRate: string;
let tileItem: string;
let tileNorm: string;
let sqmNorm: string;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);

async function rate(trade: string, description: string, unit: string, sell: number) {
  const [r] = await w.db.insert(tradeRates).values({ trade: trade as never, description, unit: unit as never, costRatePaise: Math.round(sell * 0.7), sellRatePaise: sell, sac: '995454', gstBps: 1800, createdBy: w.owner.id, updatedBy: w.owner.id }).returning({ id: tradeRates.id });
  return r!.id;
}
async function norm(name: string, activityUom: string, itemId: string, qtyPerUnit: string) {
  const [n] = await w.db.insert(materialNorms).values({ name, activityUom, itemId, qtyPerUnit, createdBy: w.owner.id }).returning({ id: materialNorms.id });
  return n!.id;
}
const tileLine = (qty: string) => ({ tradeRateId: tileRate, trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', qty, ratePaise: 4_500 });
const paintLine = () => ({ tradeRateId: paintRate, trade: 'painting', description: 'Interior emulsion, two coats', unit: 'sqft', qty: '500', ratePaise: 1_200 });
const typedLine = { trade: 'demolition', description: 'Break the old kitchen platform', unit: 'nos', qty: '1', ratePaise: 300_000 };
const list = async (bookingId: string) => ok(await go(w.manager, 'GET', `/api/bookings/${bookingId}/material-list`));

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  tileRate = await rate('flooring_tiling', 'Vitrified tile flooring', 'sqft', 4_500);
  paintRate = await rate('painting', 'Interior emulsion, two coats', 'sqft', 1_200);
  const [t] = await w.db.insert(items).values({ code: 'TILE-VIT-ML', name: 'Vitrified tiles 600 x 600 (fictional)', category: 'material', uom: 'sqft', gstBps: 1800 }).returning({ id: items.id });
  const [a] = await w.db.insert(items).values({ code: 'ADH-ML', name: 'Tile adhesive (fictional)', category: 'material', uom: 'bag', gstBps: 1800 }).returning({ id: items.id });
  tileItem = t!.id;
  tileNorm = await norm('Vitrified tiles per sq ft of floor (ML)', 'sqft', tileItem, '1.1');
  sqmNorm = await norm('Tile adhesive per sq m of floor (ML)', 'sq m', a!.id, '0.2');
  ok(await go(w.manager, 'PUT', `/api/trade-rates/${tileRate}/norms`, { normIds: [tileNorm] }));
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('a material list from the job (3.6)', () => {
  it('100 units with a norm of 1.1 drafts 110', async () => {
    const j = await worksJob(w, [tileLine('100')]);
    const m = await list(j.booking.id);
    expect(m.items).toEqual([expect.objectContaining({ itemId: tileItem, uom: 'sqft', qty: '110.000' })]);
    expect(m.lines[0]).toMatchObject({ lineNo: 1, openQty: '100.000', status: 'norms' });
    expect(m.lines[0].norms).toEqual([expect.objectContaining({ normId: tileNorm, qtyPerUnit: '1.100', qty: '110.000' })]);
  });

  it('a line with no norm is listed as No norm', async () => {
    const j = await worksJob(w, [paintLine(), typedLine]);
    const m = await list(j.booking.id);
    expect(m.items).toEqual([]);
    expect(m.lines.map((l: { status: string; statusText: string }) => [l.status, l.statusText])).toEqual([
      ['no_norm', 'No norm'],
      ['typed', 'Typed line: no norm'],
    ]);
  });

  it('measured work is left out of the open quantity', async () => {
    const j = await worksJob(w, [tileLine('100')]);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '4')]);
    const m = await list(j.booking.id);
    expect(m.lines[0]).toMatchObject({ openQty: '60.000' });
    expect(m.items[0]).toMatchObject({ qty: '66.000' });
  });

  it("Draft indent makes a draft for the job's project", async () => {
    const j = await worksJob(w, [tileLine('100')]);
    const requestId = randomUUID();
    const body = { requiredBy: today, requestId };
    const indent = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/material-list/indent`, body), 201);
    expect(indent).toMatchObject({ status: 'draft', projectId: j.booking.projectId });
    expect(indent.lines).toEqual([expect.objectContaining({ itemId: tileItem, qty: '110.000' })]);
    const again = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/material-list/indent`, body));
    expect(again.id).toBe(indent.id);
    // A supervisor never drafts from the office's list.
    refused(await go(w.supervisor, 'GET', `/api/bookings/${j.booking.id}/material-list`), 403, 'FORBIDDEN');
    // Nothing to order: no indent.
    const none = await worksJob(w, [paintLine()]);
    refused(await go(w.manager, 'POST', `/api/bookings/${none.booking.id}/material-list/indent`, { requiredBy: today }), 422, 'MATERIAL_LIST_EMPTY');
  });

  it('a different unit warns and still saves', async () => {
    const [before] = await w.db.select().from(tradeRates).where(eq(tradeRates.id, tileRate));
    const res = ok(await go(w.manager, 'PUT', `/api/trade-rates/${tileRate}/norms`, { normIds: [tileNorm, sqmNorm] }));
    expect(res.warnings).toEqual(['The norm is per sq m; this line is per sq ft. Check the figure.']);
    expect(res.norms.map((n: { normId: string }) => n.normId).sort()).toEqual([tileNorm, sqmNorm].sort());
    const read = ok(await go(w.accountant, 'GET', `/api/trade-rates/${tileRate}/norms`));
    expect(read.norms).toHaveLength(2);
    const [after] = await w.db.select().from(tradeRates).where(eq(tradeRates.id, tileRate));
    expect(after!.updatedAt).toEqual(before!.updatedAt);
    refused(await go(w.accountant, 'PUT', `/api/trade-rates/${tileRate}/norms`, { normIds: [] }), 403, 'FORBIDDEN');
    ok(await go(w.manager, 'PUT', `/api/trade-rates/${tileRate}/norms`, { normIds: [tileNorm] }));
  });
});
