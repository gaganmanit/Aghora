import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { materialNorms } from '../db/schema/contracts.js';
import { items, purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { tradeRates } from '../db/schema/sales.js';
import { auditLog } from '../db/schema/documents.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** Pass 13, 2.2 (research Q2): our cost worked out from norms, the last price paid and labour. Fictional names and rates. */
let w: VoucherWorld;
let seq = 0;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

async function item(name: string, uom: string) {
  const [i] = await w.db.insert(items).values({ code: `RA-${++seq}`, name, category: 'material', uom, gstBps: 1800 }).returning({ id: items.id });
  return i!.id;
}
/** An issued order at `ratePaise` per unit on `date`. */
async function bought(itemId: string, ratePaise: number, date: string) {
  const [po] = await w.db.insert(purchaseOrders).values({ docNo: `PO/RA/${++seq}`, vendorId: w.vendorId, projectId: w.projectId, poDate: date, placeOfSupply: '23', interState: false, taxablePaise: ratePaise, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: ratePaise, status: 'posted', issuedAt: new Date(`${date}T06:00:00Z`), createdBy: w.owner.id }).returning({ id: purchaseOrders.id });
  await w.db.insert(purchaseOrderLines).values({ poId: po!.id, lineNo: 1, itemId, description: 'Fictional', unit: 'nos', qty: '1', ratePaise, gstBps: 1800, taxablePaise: ratePaise, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });
}
async function line(description: string, costRatePaise: number | null, norms: Array<[string, string]>, labourPerUnitPaise: number | null = 1_800) {
  const [r] = await w.db.insert(tradeRates).values({ trade: 'flooring_tiling', description, unit: 'sqft', costRatePaise, sellRatePaise: 9_000, labourPerUnitPaise, createdBy: w.owner.id, updatedBy: w.owner.id }).returning({ id: tradeRates.id });
  const ids: string[] = [];
  for (const [itemId, qty] of norms) {
    const [n] = await w.db.insert(materialNorms).values({ name: `${description} norm ${++seq}`, activityUom: 'sqft', itemId, qtyPerUnit: qty, createdBy: w.owner.id }).returning({ id: materialNorms.id });
    ids.push(n!.id);
  }
  ok(await go(w.manager, 'PUT', `/api/trade-rates/${r!.id}/norms`, { normIds: ids }));
  return r!.id;
}

let tile: string;
let adhesive: string;
beforeAll(async () => {
  w = await voucherWorld();
  tile = await item('Vitrified tile 600 x 600 (fictional)', 'sqft');
  adhesive = await item('Tile adhesive (fictional)', 'kg');
  // An older, higher price and the last one: the last one counts.
  await bought(tile, 4_500, '2026-10-01');
  await bought(tile, 4_200, '2026-12-01');
  await bought(adhesive, 1_400, '2026-11-15');
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('rate analysis (Pass 13, 2.2)', () => {
  it('1.05 tile at ₹42 + 0.25 adhesive at ₹14 + labour ₹18 = ₹65.60', async () => {
    const id = await line('Vitrified tile flooring (RA 1)', 6_500, [[tile, '1.05'], [adhesive, '0.25']]);
    const a = ok(await go(w.owner, 'GET', `/api/trade-rates/${id}/analysis`));
    expect(a.rows.map((r: { ratePaise: number; priceDate: string; amountPaise: number }) => [r.ratePaise, r.priceDate, r.amountPaise])).toEqual(
      expect.arrayContaining([[4_200, '2026-12-01', 4_410], [1_400, '2026-11-15', 350]]),
    );
    expect(a).toMatchObject({ materialPaise: 4_760, labourPaise: 1_800, sundriesPaise: 0, workedPaise: 6_560, status: 'complete' });
    // The manager reads it too.
    expect(ok(await go(w.manager, 'GET', `/api/trade-rates/${id}/analysis`)).workedPaise).toBe(6_560);
  });

  it('sundries are a percentage of materials and labour', async () => {
    const id = await line('Vitrified tile flooring (RA 2)', 6_500, [[tile, '1.05'], [adhesive, '0.25']]);
    ok(await go(w.owner, 'PUT', `/api/trade-rates/${id}/analysis`, { labourPerUnitPaise: 1_800, sundriesBps: 500 }));
    // 5% of ₹65.60 is ₹3.28.
    expect(ok(await go(w.owner, 'GET', `/api/trade-rates/${id}/analysis`))).toMatchObject({ sundriesPaise: 328, workedPaise: 6_888 });
  });

  it('a norm never bought makes it Incomplete', async () => {
    const grout = await item('Tile grout (fictional)', 'kg');
    const id = await line('Vitrified tile flooring (RA 3)', 6_500, [[tile, '1.05'], [grout, '0.1']]);
    const a = ok(await go(w.owner, 'GET', `/api/trade-rates/${id}/analysis`));
    expect(a.status).toBe('incomplete');
    expect(a.workedPaise).toBeNull();
    const row = a.rows.find((r: { itemId: string }) => r.itemId === grout);
    expect(row).toMatchObject({ ratePaise: null, amountPaise: null, priceText: 'No price yet' });
    const res = await go(w.owner, 'POST', `/api/trade-rates/${id}/use-worked-cost`, { workedPaise: 4_410 });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('RATE_ANALYSIS_INCOMPLETE');
  });

  it('only the owner can use it as the cost rate', async () => {
    const id = await line('Vitrified tile flooring (RA 4)', 6_000, [[tile, '1.05'], [adhesive, '0.25']]);
    const refused = await go(w.manager, 'POST', `/api/trade-rates/${id}/use-worked-cost`, { workedPaise: 6_560 });
    expect(refused.statusCode).toBe(403);
    expect((await go(w.manager, 'PUT', `/api/trade-rates/${id}/analysis`, { labourPerUnitPaise: 0, sundriesBps: 0 })).statusCode).toBe(403);
    // What the owner saw must still be the worked cost.
    const stale = await go(w.owner, 'POST', `/api/trade-rates/${id}/use-worked-cost`, { workedPaise: 6_000 });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('RATE_ANALYSIS_CHANGED');
    const used = ok(await go(w.owner, 'POST', `/api/trade-rates/${id}/use-worked-cost`, { workedPaise: 6_560 }));
    expect(used).toMatchObject({ costRatePaise: 6_560 });
    const [row] = await w.db.select().from(tradeRates).where(eq(tradeRates.id, id));
    expect(row!.costRatePaise).toBe(6_560);
    expect(row!.costWorkedAt).toBeInstanceOf(Date);
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits.find((x) => x.action === 'use_worked_cost')).toMatchObject({ before: expect.objectContaining({ costRatePaise: 6_000 }), after: expect.objectContaining({ costRatePaise: 6_560 }) });
  });

  it('an accountant gets 403', async () => {
    const id = await line('Vitrified tile flooring (RA 5)', 6_500, [[tile, '1.05']]);
    expect((await go(w.accountant, 'GET', `/api/trade-rates/${id}/analysis`)).statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', `/api/trade-rates/${id}/analysis`)).statusCode).toBe(403);
  });

  it('a cost 5% below worked is marked', async () => {
    // Worked ₹65.60. ₹62.00 is 5.8% below: marked. ₹63.00 is 4.1% below: not marked.
    const old = await line('Vitrified tile flooring (RA 6)', 6_200, [[tile, '1.05'], [adhesive, '0.25']]);
    const fresh = await line('Vitrified tile flooring (RA 7)', 6_300, [[tile, '1.05'], [adhesive, '0.25']]);
    const list = ok(await go(w.accountant, 'GET', '/api/trade-rates'));
    expect(list.find((r: { id: string }) => r.id === old).costMayBeOld).toBe(true);
    expect(list.find((r: { id: string }) => r.id === fresh).costMayBeOld).toBe(false);
  });
});
