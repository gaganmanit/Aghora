import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { fiscalPeriods } from '../db/schema/accounting.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

// Pass 9 review I-4 (retry protection), M-2 (dates and the period lock) and M-8 (same day by
// when the issue was keyed in) for returns to stock.
let w: BillWorld;
let cement: string;
const TODAY = todayIst();
const shift = (days: number) => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const giveBack = (id: string, body: Record<string, unknown>, actor = w.supervisor) =>
  call(w.app, actor, 'POST', `/api/stock/issues/${id}/return`, { reason: 'Unused after the pour', date: TODAY, ...body });
const issue = async (qty: string, date = TODAY, actor = w.supervisor) =>
  ok(await call(w.app, actor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date, qty }), 201).id as string;
const returnsOf = async (issueId: string) =>
  (await w.db.select().from(stockMovements).where(eq(stockMovements.returnsMovementId, issueId))).length;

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

describe('I-4: a return tapped twice is saved once', () => {
  it('the same request id replays the first return', async () => {
    const id = await issue('20');
    const requestId = randomUUID();
    const first = ok(await giveBack(id, { qty: '8', requestId, expectedOperatorId: w.supervisor.id }), 201);
    const again = ok(await giveBack(id, { qty: '8', requestId: requestId.toUpperCase(), expectedOperatorId: w.supervisor.id }), 200);
    expect(again.id).toBe(first.id);
    expect(await returnsOf(id)).toBe(1);
    const [entries] = (await w.db.execute<{ n: number }>(sql`select count(*)::int as n from journal_entries where source_type = 'stock_return' and source_id = ${first.id}`)).rows;
    expect(entries!.n).toBe(1);
  });

  it('the same request id with other details is refused', async () => {
    const id = await issue('10');
    const requestId = randomUUID();
    ok(await giveBack(id, { qty: '2', requestId }), 201);
    const res = ok(await giveBack(id, { qty: '3', requestId }), 409);
    expect(res.code).toBe('STOCK_RETURN_CHANGED');
    expect(await returnsOf(id)).toBe(1);
  });

  it('another login with the screen open is refused', async () => {
    const id = await issue('5');
    const res = ok(await giveBack(id, { qty: '1', requestId: randomUUID(), expectedOperatorId: w.manager.id }), 409);
    expect(res.code).toBe('STOCK_RETURN_OPERATOR_CHANGED');
  });
});

describe('M-2: return dates', () => {
  it('a future date is refused', async () => {
    const id = await issue('5', TODAY, w.manager);
    expect(ok(await giveBack(id, { qty: '1', date: shift(1) }, w.manager), 422).code).toBe('FUTURE_DATE');
  });

  it('a supervisor dates a return today', async () => {
    // Keyed in today for yesterday (M-8 lets the supervisor return it); the return is dated today.
    const id = await issue('5', shift(-1));
    expect(ok(await giveBack(id, { qty: '1', date: shift(-1) }), 422)).toMatchObject({ code: 'RETURN_DATE_TODAY', message: ERROR_MESSAGES.RETURN_DATE_TODAY });
    ok(await giveBack(id, { qty: '1' }), 201);
  });

  it('a zero-value return still respects the locked month', async () => {
    const [m] = await w.db.insert(stockMovements).values({
      projectId: w.projectId, itemId: cement, date: '2026-11-10', type: 'ISSUE', qty: '-3', unitCostPaise: 0, valuePaise: 0, sourceType: 'issue', createdBy: w.manager.id,
    }).returning();
    await w.db.insert(fiscalPeriods).values({ month: '2026-11-01', lockedAt: new Date(), lockedBy: w.owner.id });
    const res = ok(await giveBack(m!.id, { qty: '1', date: '2026-11-20' }, w.manager), 422);
    expect(res.code).toBe('PERIOD_LOCKED');
    await w.db.delete(fiscalPeriods).where(eq(fiscalPeriods.month, '2026-11-01'));
  });
});

describe('M-8: the supervisor\'s same day is the day the issue was keyed in', () => {
  it('an issue keyed in today for yesterday can be returned by the supervisor', async () => {
    const id = await issue('6', shift(-1));
    ok(await giveBack(id, { qty: '2' }), 201);
  });

  it('an issue keyed in on an earlier day cannot', async () => {
    const [m] = await w.db.insert(stockMovements).values({
      projectId: w.projectId, itemId: cement, date: shift(-2), type: 'ISSUE', qty: '-6', unitCostPaise: 38_000, valuePaise: -228_000, sourceType: 'issue',
      createdBy: w.supervisor.id, createdAt: new Date(Date.now() - 2 * 86_400_000),
    }).returning();
    expect(ok(await giveBack(m!.id, { qty: '1' }), 403).code).toBe('RETURN_SAME_DAY_ONLY');
  });
});
