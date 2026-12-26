import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/** Pass 9, 3.1: several items issued on one slip, all or nothing. */
let w: BillWorld;
const TODAY = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

async function item(code: string, name: string, uom: string) {
  return ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: `${code}-${randomUUID().slice(0, 6)}`, name, category: 'material', uom, gstBps: 0 }), 201).id as string;
}
async function stock(itemId: string, qty: string, valuePaise: number) {
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId, date: '2026-12-01', type: 'GRN_IN', qty, unitCostPaise: Math.round(valuePaise / Number(qty)), valuePaise, sourceType: 'test', createdBy: w.owner.id,
  });
}
async function balance(itemId: string) {
  const r = await w.db.execute<{ qty: string; n: number }>(sql`select coalesce(sum(qty), 0)::numeric(14,3)::text as qty, count(*)::int as n from stock_movements where item_id = ${itemId}`);
  return r.rows[0]!;
}
async function stEntries(ids: string[]) {
  const r = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from journal_entries where source_type = 'stock_issue' and source_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
  return r.rows[0]!.n;
}
const slip = (body: Record<string, unknown>, actor = w.supervisor) => call(w.app, actor, 'POST', '/api/stock/issue-slips', { projectId: w.projectId, date: TODAY, ...body });

beforeAll(async () => {
  w = await billWorld();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('issue slip', () => {
  it('two lines, one slip', async () => {
    const cement = await item('CEM', 'Fictional cement OPC 53', 'bag');
    const sand = await item('SND', 'Fictional river sand', 'brass');
    await stock(cement, '100', 3_800_000);
    await stock(sand, '10', 5_000_000);
    const res = ok(await slip({ note: 'Fictional slab pour', lines: [{ itemId: cement, qty: '20' }, { itemId: sand, qty: '2' }] }, w.manager), 201);
    expect(res.slipId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.movements).toHaveLength(2);
    expect(res.movements.map((m: { itemId: string }) => m.itemId)).toEqual([cement, sand]);
    for (const m of res.movements) expect(m).toMatchObject({ type: 'ISSUE', slipId: res.slipId, projectId: w.projectId });
    expect(res.movements.map((m: { qty: string }) => m.qty)).toEqual(['-20.000', '-2.000']);
    expect(await stEntries(res.movements.map((m: { id: string }) => m.id))).toBe(2);
  });

  it('one short line saves nothing', async () => {
    const cement = await item('CEM', 'Fictional cement PPC', 'bag');
    const sand = await item('SND', 'Fictional M-sand', 'brass');
    await stock(cement, '12', 456_000);
    await stock(sand, '10', 5_000_000);
    const before = await balance(sand);
    const res = ok(await slip({ lines: [{ itemId: sand, qty: '2' }, { itemId: cement, qty: '20' }] }), 422);
    expect(res.code).toBe('INSUFFICIENT_STOCK');
    expect(res.message).toMatch(/Fictional cement PPC/);
    expect(await balance(sand)).toEqual(before);
    expect((await balance(cement)).qty).toBe('12.000');
  });

  it('retry returns the same slip', async () => {
    const cement = await item('CEM', 'Fictional cement retry', 'bag');
    const sand = await item('SND', 'Fictional sand retry', 'brass');
    await stock(cement, '50', 1_900_000);
    await stock(sand, '5', 2_500_000);
    const body = { requestId: randomUUID(), expectedOperatorId: w.supervisor.id, lines: [{ itemId: cement, qty: '10' }, { itemId: sand, qty: '1' }] };
    const first = ok(await slip(body), 201);
    const again = ok(await slip(body), 201);
    expect(again).toEqual(first);
    expect((await balance(cement)).qty).toBe('40.000');
    expect((await balance(sand)).qty).toBe('4.000');
    // The same request with other lines is refused, and nothing more moves.
    expect(ok(await slip({ ...body, lines: [{ itemId: cement, qty: '11' }, { itemId: sand, qty: '1' }] }), 409).code).toBe('STOCK_ISSUE_CHANGED');
    expect((await balance(cement)).qty).toBe('40.000');
  });

  it('supervisor gets no money', async () => {
    const cement = await item('CEM', 'Fictional cement money', 'bag');
    await stock(cement, '30', 1_140_000);
    const res = ok(await slip({ lines: [{ itemId: cement, qty: '5' }] }), 201);
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/valuePaise|unitCostPaise/);
    const office = ok(await slip({ lines: [{ itemId: cement, qty: '5' }] }, w.manager), 201);
    expect(office.movements[0]).toMatchObject({ valuePaise: -190_000, unitCostPaise: 38_000 });
  });

  it('distinct items and a site the supervisor is on', async () => {
    const cement = await item('CEM', 'Fictional cement twice', 'bag');
    await stock(cement, '30', 1_140_000);
    expect(ok(await slip({ lines: [{ itemId: cement, qty: '1' }, { itemId: cement, qty: '2' }] }), 400).code).toBeDefined();
    expect(ok(await slip({ projectId: w.otherProjectId, lines: [{ itemId: cement, qty: '1' }] }), 403).code).toBe('PROJECT_FORBIDDEN');
    expect(ERROR_MESSAGES.SLIP_ITEM_TWICE).toBeTruthy();
  });
});
