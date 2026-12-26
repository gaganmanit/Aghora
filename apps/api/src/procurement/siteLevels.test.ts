import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 13, 1.3: a reorder level per site, falling back to the item's own. */
let w: BillWorld;
let cement: string;
let paint: string;
const go = (u: Signed, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
  method === 'DELETE' ? w.app.inject({ method, url, headers: { authorization: `Bearer ${u.token}` } }) : call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const stockIn = (projectId: string, itemId: string, qty: string) =>
  w.db.insert(stockMovements).values({ projectId, itemId, date: '2026-12-01', type: 'GRN_IN', qty, unitCostPaise: 10_000, valuePaise: Number(qty) * 10_000, sourceType: 'test', createdBy: w.owner.id });
const low = async (projectId: string) => ok(await go(w.accountant, 'GET', `/api/stock/low?projectId=${projectId}`)).rows as Array<Record<string, unknown>>;
const level = (projectId: string, itemId: string, body: unknown, u: Signed = w.accountant) => go(u, 'PUT', `/api/projects/${projectId}/stock-levels/${itemId}`, body);

beforeAll(async () => {
  w = await billWorld();
  const item = async (code: string, name: string, uom: string, reorderLevel: string | null) =>
    ok(await go(w.accountant, 'POST', '/api/items', { code, name, category: 'material', uom, gstBps: 1800, reorderLevel }), 201).id as string;
  // The item has no level of its own; the villa (w.projectId) sets 50, the painting job (other) sets none.
  cement = await item('SL-CEM', 'Cement OPC 53', 'bag', null);
  paint = await item('SL-PNT', 'Wall putty', 'kg', '100');
  await stockIn(w.projectId, cement, '40');
  await stockIn(w.otherProjectId, cement, '40');
  await stockIn(w.projectId, paint, '30');
  await stockIn(w.otherProjectId, paint, '30');
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('a reorder level per site', () => {
  it('cement at 40 bags lists the villa (level 50) and not the painting job (no level)', async () => {
    const set = ok(await level(w.projectId, cement, { reorderLevel: '50' }));
    expect(set).toMatchObject({ itemId: cement, projectId: w.projectId, reorderLevel: '50.000', reorderQty: null });
    expect((await low(w.projectId)).find((r) => r.itemId === cement)).toMatchObject({ reorderLevel: '50.000', balance: '40.000', short: '10.000' });
    expect((await low(w.otherProjectId)).some((r) => r.itemId === cement)).toBe(false);
    // The stock balances read flags it on the villa only.
    const balances = ok(await go(w.accountant, 'GET', '/api/stock/balances')) as Array<{ projectId: string; itemId: string; low: boolean; reorderLevel: string | null; siteLevel: boolean }>;
    expect(balances.find((b) => b.projectId === w.projectId && b.itemId === cement)).toMatchObject({ low: true, reorderLevel: '50.000', siteLevel: true });
    expect(balances.find((b) => b.projectId === w.otherProjectId && b.itemId === cement)).toMatchObject({ low: false, reorderLevel: null, siteLevel: false });
    // The site's levels are listed for the stock screen.
    const listed = ok(await go(w.accountant, 'GET', `/api/projects/${w.projectId}/stock-levels`)) as Array<{ itemId: string }>;
    expect(listed.map((r) => r.itemId)).toEqual([cement]);
    const audit = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity = 'item_site_levels'`);
    expect(audit.rows[0]!.n).toBeGreaterThanOrEqual(1);
  });

  it('a site level of 0 never lists the item', async () => {
    ok(await level(w.projectId, paint, { reorderLevel: '0' }));
    expect((await low(w.projectId)).some((r) => r.itemId === paint)).toBe(false);
    // The item's own level of 100 still lists it on the other site.
    expect((await low(w.otherProjectId)).find((r) => r.itemId === paint)).toMatchObject({ reorderLevel: '100.000', short: '70.000' });
  });

  it("deleting the site level falls back to the item's", async () => {
    ok(await go(w.accountant, 'DELETE', `/api/projects/${w.projectId}/stock-levels/${paint}`));
    expect((await low(w.projectId)).find((r) => r.itemId === paint)).toMatchObject({ reorderLevel: '100.000' });
    // Deleting again is harmless.
    ok(await go(w.accountant, 'DELETE', `/api/projects/${w.projectId}/stock-levels/${paint}`));
  });

  it('a supervisor cannot set a level', async () => {
    const res = await level(w.projectId, cement, { reorderLevel: '10' }, w.supervisor);
    expect(res.statusCode).toBe(403);
    expect((await go(w.supervisor, 'DELETE', `/api/projects/${w.projectId}/stock-levels/${cement}`)).statusCode).toBe(403);
  });

  it('a reorder quantity must be above zero, and a level cannot be negative', async () => {
    expect((await level(w.projectId, cement, { reorderLevel: '-1' })).statusCode).toBe(400);
    expect((await level(w.projectId, cement, { reorderLevel: '10', reorderQty: '0' })).statusCode).toBe(400);
    expect(ok(await level(w.projectId, cement, { reorderLevel: '60', reorderQty: '100' }))).toMatchObject({ reorderLevel: '60.000', reorderQty: '100.000' });
  });

  it('0162 runs twice', async () => {
    const file = readFileSync(new URL('../db/migrations/0162_item_site_levels.sql', import.meta.url), 'utf8');
    for (let i = 0; i < 2; i++) for (const stmt of file.split('--> statement-breakpoint')) if (stmt.trim()) await w.db.execute(sql.raw(stmt));
    const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from item_site_levels`);
    expect(rows.rows[0]!.n).toBe(1);
  });
});
