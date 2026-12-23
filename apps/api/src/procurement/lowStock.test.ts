import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { parties } from '../db/schema/masters.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { writeIndent } from '../test/indent.js';

/** Pass 8, 3.2: running low on site, counting what is already on order. */
let w: BillWorld;
let cement: string;
let sand: string;
let steel: string;
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const stockIn = (itemId: string, qty: string) =>
  w.db.insert(stockMovements).values({ projectId: w.projectId, itemId, date: '2026-12-01', type: 'GRN_IN', qty, unitCostPaise: 10_000, valuePaise: Number(qty) * 10_000, sourceType: 'test', createdBy: w.owner.id });

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  const item = async (code: string, name: string, uom: string, reorderLevel: string | null) =>
    ok(await go(w.accountant, 'POST', '/api/items', { code, name, category: 'material', uom, gstBps: 1800, reorderLevel }), 201).id as string;
  cement = await item('LOW-CEM', 'Cement OPC 53', 'bag', '50');
  sand = await item('LOW-SAND', 'River sand', 'cft', null);
  steel = await item('LOW-STL', 'TMT bar 12 mm', 'kg', '200');
  await stockIn(cement, '30');
  await stockIn(sand, '1');
  await stockIn(steel, '150');
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

const low = async (u: Signed = w.supervisor) => ok(await go(u, 'GET', `/api/stock/low?projectId=${w.projectId}`)).rows as Array<Record<string, unknown>>;

describe('running low on site', () => {
  it('below level and nothing on order', async () => {
    const rows = await low();
    const row = rows.find((r) => r.itemId === cement);
    expect(row).toMatchObject({ itemName: 'Cement OPC 53', uom: 'bag', reorderLevel: '50.000', balance: '30.000', onOrder: '0.000', short: '20.000', projectId: w.projectId });
    // An item with no level is never listed.
    expect(rows.some((r) => r.itemId === sand)).toBe(false);
    // No money for the supervisor (or anyone): quantities only.
    expect(JSON.stringify(rows)).not.toMatch(/Paise/);
  });

  it('approved indent covers it', async () => {
    const indent = ok(await go(w.supervisor, 'POST', '/api/indents', { projectId: w.projectId, requiredBy: '2026-12-30', lines: [{ itemId: cement, qty: '40' }] }), 201);
    // A draft indent is not on order yet.
    expect((await low()).some((r) => r.itemId === cement)).toBe(true);
    ok(await writeIndent(w, indent));
    ok(await go(w.manager, 'POST', `/api/indents/${indent.id}/approve`, {}));
    expect((await low()).some((r) => r.itemId === cement)).toBe(false);
  });

  it('an open purchase order counts what is not yet received', async () => {
    ok(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId: steel, ratePaise: 6_000, gstBps: 1800, preferredRank: 1, validFrom: '2026-12-01' }), 201);
    expect((await low(w.accountant)).find((r) => r.itemId === steel)).toMatchObject({ short: '50.000', onOrder: '0.000' });
    let po = ok(await go(w.accountant, 'POST', '/api/purchase-orders', {
      projectId: w.projectId, vendorId: w.vendorId, poDate: '2026-12-20', lines: [{ itemId: steel, qty: '60', ratePaise: 6_000, gstBps: 1800 }],
    }), 201);
    for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      po = ok(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${action}`, {}));
    }
    expect((await low(w.accountant)).some((r) => r.itemId === steel)).toBe(false);
  });

  it('supervisor on another site gets 403', async () => {
    const res = await go(w.supervisor, 'GET', `/api/stock/low?projectId=${w.otherProjectId}`);
    expect(res.statusCode).toBe(403);
    // Without a site, a supervisor gets their own sites only.
    const all = ok(await go(w.supervisor, 'GET', '/api/stock/low')).rows as Array<{ projectId: string }>;
    expect(all.every((r) => r.projectId === w.projectId)).toBe(true);
  });
});
