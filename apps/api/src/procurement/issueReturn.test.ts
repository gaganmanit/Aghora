import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { materialCheck } from '../contracts/materialCheck.js';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { stockMovements } from '../db/schema/procurement.js';
import { dailyReports, dprMaterials } from '../db/schema/site.js';
import { billWorld, call, entryLines, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

/** Pass 9, 3.2: a wrong or returned issue goes back to stock against the issue. */
let w: BillWorld;
let cement: string;
let gupta: string;
let wo: Awaited<ReturnType<typeof issuedWorkOrder>>;
const TODAY = todayIst();
const daysAgo = (n: number) => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const giveBack = (id: string, body: Record<string, unknown>, actor = w.supervisor) =>
  call(w.app, actor, 'POST', `/api/stock/issues/${id}/return`, { reason: 'Unused after the pour', date: TODAY, ...body });

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Fictional cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  const norm = ok(await call(w.app, w.manager, 'POST', '/api/norms', { name: 'Fictional RCC cement', activityUom: 'cum', itemId: cement, qtyPerUnit: '8', tolerancePct: 3 }), 201).id;
  gupta = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
  wo = await issuedWorkOrder(w, gupta, 'Fictional slab', { normId: norm });
  await w.db.insert(stockMovements).values({
    projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '200', unitCostPaise: 38_000, valuePaise: 7_600_000, sourceType: 'test', createdBy: w.owner.id,
  });
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('return an issue to stock', () => {
  let issueId: string;

  it('returned bags leave the material check', async () => {
    const issue = ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '20', contractorId: gupta }), 201);
    issueId = issue.id;
    expect(issue.workOrderId).toBe(wo.id);
    // The day's report gives the 20 bags to the order.
    const [d] = await w.db.insert(dailyReports).values({ docNo: 'DPR/TEST/1', projectId: w.projectId, reportDate: TODAY, weather: 'clear', status: 'posted', createdBy: w.supervisor.id }).returning();
    await w.db.insert(dprMaterials).values({ dprId: d!.id, lineNo: 1, itemId: cement, qty: '20', contractorId: gupta, workOrderId: wo.id });

    const back = ok(await giveBack(issueId, { qty: '8' }), 201);
    expect(back).toMatchObject({ type: 'RETURN', qty: '8.000', returnsMovementId: issueId, contractorId: gupta, workOrderId: wo.id, projectId: w.projectId, itemId: cement });
    expect(back).not.toHaveProperty('valuePaise');
    const check = await materialCheck(w.db, { id: wo.id, projectId: w.projectId, contractorId: gupta }, TODAY);
    expect(check[0]!.issuedQtyToDate).toBe('12.000');

    const [row] = (await w.db.execute<{ journal_entry_id: string; value_paise: number; unit_cost_paise: number }>(sql`select journal_entry_id, value_paise::int as value_paise, unit_cost_paise::int as unit_cost_paise from stock_movements where id = ${back.id}`)).rows;
    expect(row).toMatchObject({ value_paise: 304_000, unit_cost_paise: 38_000 });
    const lines = await entryLines(w.db, row!.journal_entry_id);
    expect(lines.map((l) => ({ code: l.code, debit: l.debit, credit: l.credit, projectId: l.projectId }))).toEqual([
      { code: '1195', debit: 304_000, credit: 0, projectId: w.projectId },
      { code: '5100', debit: 0, credit: 304_000, projectId: w.projectId },
    ]);
    const [entry] = (await w.db.execute<{ entry_no: string }>(sql`select entry_no from journal_entries where id = ${row!.journal_entry_id}`)).rows;
    expect(entry!.entry_no).toMatch(/^ST\//);
  });

  it('cannot return more than issued', async () => {
    const res = ok(await giveBack(issueId, { qty: '13' }), 422);
    expect(res).toMatchObject({ code: 'RETURN_MORE_THAN_ISSUED', message: ERROR_MESSAGES.RETURN_MORE_THAN_ISSUED('12 bag') });
    // The rest can go back, and then nothing more.
    ok(await giveBack(issueId, { qty: '12' }), 201);
    expect(ok(await giveBack(issueId, { qty: '0.001' }), 422).code).toBe('RETURN_MORE_THAN_ISSUED');
    const [bal] = (await w.db.execute<{ qty: string; value: string }>(sql`select sum(qty)::numeric(14,3)::text as qty, sum(value_paise)::text as value from stock_movements where item_id = ${cement}`)).rows;
    expect(bal).toEqual({ qty: '200.000', value: '7600000' });
  });

  it('supervisor only on the same day', async () => {
    // Keyed in two days ago (review M-8: an issue keyed in today for an earlier day can still go back on site).
    const [old] = await w.db.insert(stockMovements).values({
      projectId: w.projectId, itemId: cement, date: daysAgo(2), type: 'ISSUE', qty: '-5', unitCostPaise: 38_000, valuePaise: -190_000, sourceType: 'issue',
      createdBy: w.manager.id, createdAt: new Date(Date.now() - 2 * 86_400_000),
    }).returning();
    const res = ok(await giveBack(old!.id, { qty: '1' }), 403);
    expect(res).toMatchObject({ code: 'RETURN_SAME_DAY_ONLY', message: ERROR_MESSAGES.RETURN_SAME_DAY_ONLY });
    ok(await giveBack(old!.id, { qty: '1' }, w.manager), 201);
    expect(ok(await giveBack(old!.id, { qty: '1', date: daysAgo(3) }, w.manager), 422).code).toBe('RETURN_BEFORE_ISSUE');
    // The accountant does not issue stock, so cannot return it either.
    expect((await giveBack(old!.id, { qty: '1' }, w.accountant)).statusCode).toBe(403);
    // A supervisor off the site cannot see the issue.
    await call(w.app, w.owner, 'PUT', `/api/users/${w.supervisor.id}/projects`, { projectIds: [w.otherProjectId] });
    const today = ok(await call(w.app, w.manager, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: TODAY, qty: '2' }), 201);
    expect(ok(await giveBack(today.id, { qty: '1' }), 403).code).toBe('PROJECT_FORBIDDEN');
    await call(w.app, w.owner, 'PUT', `/api/users/${w.supervisor.id}/projects`, { projectIds: [w.projectId] });
  });

  it('migration 0086 runs twice and keeps a return tied to its issue', async () => {
    const file = readFileSync(join(MIGRATIONS_DIR, '0086_stock_issue_returns.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await w.db.execute(sql.raw(s));
    const refused = await w.db
      .insert(stockMovements)
      .values({ projectId: w.projectId, itemId: cement, date: TODAY, type: 'RETURN', qty: '1', unitCostPaise: 0, valuePaise: 0, sourceType: 'test', createdBy: w.owner.id })
      .then(() => 'saved', (e: { cause?: { constraint?: string } }) => e.cause?.constraint ?? 'refused');
    expect(refused).toBe('stock_movements_return_check');
  });
});
