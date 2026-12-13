import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
let itemId: string;
const today = todayIst();
const ok = (r: Awaited<ReturnType<typeof call>>, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
beforeEach(async () => {
  w = await billWorld();
  itemId = ok(await call(w.app, w.accountant, 'POST', '/api/items', {
    code: 'ISSUE-' + randomUUID().slice(0, 8), name: 'Fictional recovery cement', category: 'material', uom: 'bag', gstBps: 0,
  }), 201).id;
  await restock('10', 10000);
});
afterEach(async () => { await w?.ctx.close(); });
async function restock(qty: string, valuePaise: number) {
  return w.db.insert(stockMovements).values({ projectId: w.projectId, itemId, date: today,
    type: 'GRN_IN', qty, unitCostPaise: 1000, valuePaise, sourceType: 'opening', createdBy: w.owner.id });
}
const intent = (over: Record<string, unknown> = {}) => ({ projectId: w.projectId, itemId, date: today, qty: '1', note: 'Fictional slab', requestId: randomUUID(), ...over });
const create = (body: unknown, actor = w.supervisor) => call(w.app, actor, 'POST', '/api/stock/issues', body);
const lookup = (requestId: string, projectId = w.projectId, actor = w.supervisor, expectedOperatorId?: string) => call(w.app, actor, 'GET',
  `/api/stock/issues/requests/${requestId}?projectId=${projectId}${expectedOperatorId ? '&expectedOperatorId=' + expectedOperatorId : ''}`);
async function counts() {
  return (await w.db.execute<{ movements: number; journals: number; issueAudits: number; journalAudits: number }>(sql`select
    (select count(*)::int from stock_movements where type='ISSUE' and item_id=${itemId}) as movements,
    (select count(*)::int from journal_entries where source_type='stock_issue' and source_id in (select id from stock_movements where item_id=${itemId})) as journals,
    (select count(*)::int from audit_log where entity='stock_movements' and action='issue' and entity_id in (select id::text from stock_movements where item_id=${itemId})) as "issueAudits",
    (select count(*)::int from audit_log where entity='journal_entries' and entity_id in (select id::text from journal_entries where source_type='stock_issue' and source_id in (select id from stock_movements where item_id=${itemId}))) as "journalAudits"`)).rows[0]!;
}

it('recovers the exact movement after a lost reply even after inventory is exhausted and its journal month is locked', async () => {
  const body = intent({ qty: '10', note: '  Fictional slab  ', expectedOperatorId: w.supervisor.id });
  const first = ok(await create(body), 201);
  expect(first).toMatchObject({ createdBy: w.supervisor.id, requestId: body.requestId, projectId: w.projectId, itemId,
    date: today, qty: '-10.000', note: 'Fictional slab' });
  expect(first).not.toHaveProperty('requestFingerprint');
  expect(first).not.toHaveProperty('unitCostPaise');
  expect(first).not.toHaveProperty('valuePaise');
  ok(await call(w.app, w.owner, 'POST', '/api/periods/' + today.slice(0, 7) + '/lock'));
  const replay = ok(await create({ ...body, qty: '10.000', note: 'Fictional slab',
    projectId: w.projectId.toUpperCase(), itemId: itemId.toUpperCase(), requestId: body.requestId.toUpperCase() }), 201);
  expect(replay).toEqual(first);
  const saved = await lookup(body.requestId.toUpperCase(), w.projectId.toUpperCase(), w.supervisor, w.supervisor.id);
  expect(ok(saved)).toEqual(first);
  expect(saved.headers['cache-control']).toBe('no-store');
  expect(ok(await create(intent()), 422).code).toBe('INSUFFICIENT_STOCK');
  expect(await counts()).toEqual({ movements: 1, journals: 1, issueAudits: 1, journalAudits: 1 });
});

it('serializes concurrent exact replays into one movement, valuation, journal and issue audit', async () => {
  const body = intent();
  const results = await Promise.all(Array.from({ length: 6 }, () => create(body)));
  expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201, 201]);
  expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
  const [balance] = await w.db.execute<{ qty: string; value: number }>(sql`select sum(qty)::text as qty, sum(value_paise)::int as value from stock_movements where item_id=${itemId}`).then((r) => r.rows);
  expect(balance).toEqual({ qty: '9.000', value: 9000 });
  expect(await counts()).toEqual({ movements: 1, journals: 1, issueAudits: 1, journalAudits: 1 });
});

async function gate() {
  let ready!: () => void, free!: () => void;
  const locked = new Promise<void>((r) => { ready = r; });
  const release = new Promise<void>((r) => { free = r; });
  const holding = w.db.transaction(async (tx) => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await release; });
  await locked;
  return async () => { free(); await holding; };
}
async function waiting(count: number) {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const r = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (r.rows[0]!.n >= count) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error('Requests did not reach the synthetic lock gate');
}
it('makes lookup wait for an in-flight creation and returns its committed exact movement', async () => {
  const body = intent(), release = await gate();
  const posting = create(body);
  let reading: ReturnType<typeof lookup> | undefined;
  try { await waiting(1); reading = lookup(body.requestId); await waiting(2); } finally { await release(); }
  const first = ok(await posting, 201);
  expect(ok(await reading!)).toEqual(first);
  expect(await counts()).toEqual({ movements: 1, journals: 1, issueAudits: 1, journalAudits: 1 });
});

it.each(['qty', 'date', 'note', 'itemId', 'projectId'] as const)('refuses the same operator key with different %s without moving stock again', async (field) => {
  const body = intent();
  const first = ok(await create(body, w.manager), 201);
  const nextDate = new Date(today + 'T00:00:00Z'); nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  const changes = { qty: '2', date: nextDate.toISOString().slice(0, 10), note: 'Changed fictional slab', itemId: randomUUID(), projectId: w.otherProjectId };
  expect(ok(await create({ ...body, [field]: changes[field] }, w.manager), 409).code).toBe('STOCK_ISSUE_CHANGED');
  expect(ok(await lookup(body.requestId, w.projectId, w.manager)).id).toBe(first.id);
  expect(await counts()).toEqual({ movements: 1, journals: 1, issueAudits: 1, journalAudits: 1 });
});

it('keeps an actor key independent from other operators and requires the exact lookup project', async () => {
  const body = intent(), first = ok(await create(body), 201);
  expect(ok(await lookup(body.requestId, w.projectId, w.manager), 404).code).toBe('STOCK_ISSUE_NOT_FOUND');
  expect(ok(await lookup(body.requestId, w.otherProjectId, w.manager), 404).code).toBe('STOCK_ISSUE_NOT_FOUND');
  const other = ok(await create(body, w.manager), 201);
  expect(other.id).not.toBe(first.id);
  expect(other.createdBy).toBe(w.manager.id);
  expect(other.valuePaise).toBe(-1000);
  expect(other).not.toHaveProperty('requestFingerprint');
  expect(ok(await lookup(body.requestId, w.projectId, w.manager))).toEqual(other);
});

it('never reveals or replays a request after the supervisor loses access to its original project', async () => {
  const body = intent();
  ok(await create(body), 201);
  ok(await w.app.inject({ method: 'PUT', url: '/api/users/' + w.supervisor.id + '/projects', headers: { authorization: 'Bearer ' + w.owner.token }, payload: { projectIds: [w.otherProjectId] } }));
  expect(ok(await create(body), 403).code).toBe('PROJECT_FORBIDDEN');
  expect(ok(await create({ ...body, projectId: w.otherProjectId }), 403).code).toBe('PROJECT_FORBIDDEN');
  expect(ok(await lookup(body.requestId), 403).code).toBe('PROJECT_FORBIDDEN');
  expect(ok(await lookup(randomUUID()), 403).code).toBe('PROJECT_FORBIDDEN');
  expect(ok(await lookup(body.requestId, w.otherProjectId), 404).code).toBe('STOCK_ISSUE_NOT_FOUND');
  expect(await counts()).toEqual({ movements: 1, journals: 1, issueAudits: 1, journalAudits: 1 });
});

it('pins the expected operator on both create and lookup without disclosing another operator’s request', async () => {
  const body = intent({ expectedOperatorId: w.supervisor.id });
  ok(await create(body), 201);
  expect(ok(await create(body, w.manager), 409).code).toBe('STOCK_ISSUE_OPERATOR_CHANGED');
  expect(ok(await lookup(body.requestId, w.projectId, w.manager, w.supervisor.id), 409).code).toBe('STOCK_ISSUE_OPERATOR_CHANGED');
  expect(ok(await lookup(randomUUID(), w.projectId, w.manager, w.supervisor.id), 409).code).toBe('STOCK_ISSUE_OPERATOR_CHANGED');
  expect(await counts()).toEqual({ movements: 1, journals: 1, issueAudits: 1, journalAudits: 1 });
});

it('leaves failed stock requests unconsumed and accepts a later exact retry after replenishment', async () => {
  const body = intent({ qty: '12' });
  expect(ok(await create(body), 422).code).toBe('INSUFFICIENT_STOCK');
  expect(ok(await lookup(body.requestId), 404).code).toBe('STOCK_ISSUE_NOT_FOUND');
  expect(await counts()).toEqual({ movements: 0, journals: 0, issueAudits: 0, journalAudits: 0 });
  await restock('2', 2000);
  const first = ok(await create(body), 201);
  expect(ok(await create(body), 201)).toEqual(first);
  expect(await counts()).toEqual({ movements: 1, journals: 1, issueAudits: 1, journalAudits: 1 });
});

it('keeps legacy requests independent and normalizes absent versus null notes for keyed replays', async () => {
  const { requestId: _request, ...legacy } = intent();
  const a = ok(await create(legacy), 201), b = ok(await create(legacy), 201);
  expect(a.id).not.toBe(b.id);
  expect(a).not.toHaveProperty('requestId');
  const body = intent({ note: undefined });
  const first = ok(await create(body), 201);
  expect(ok(await create({ ...body, note: null }), 201)).toEqual(first);
  expect(await counts()).toEqual({ movements: 3, journals: 3, issueAudits: 3, journalAudits: 3 });
});

it('requires stock.issue, validates request identity and scope, and returns an explicit absent result', async () => {
  const body = intent();
  expect((await w.app.inject({ method: 'GET', url: `/api/stock/issues/requests/${body.requestId}?projectId=${w.projectId}` })).statusCode).toBe(401);
  expect((await create(body, w.accountant)).statusCode).toBe(403);
  expect((await lookup(body.requestId, w.projectId, w.accountant)).statusCode).toBe(403);
  const absent = await lookup(body.requestId);
  expect(ok(absent, 404).code).toBe('STOCK_ISSUE_NOT_FOUND');
  expect(absent.headers['cache-control']).toBe('no-store');
  for (const patch of [{ requestId: 'invalid' }, { expectedOperatorId: 'invalid' }, { qty: '0' }, { qty: '-1' }]) {
    expect(ok(await create({ ...body, ...patch }), 400).code).toBe('VALIDATION');
  }
  for (const path of [`/api/stock/issues/requests/${body.requestId}`, `/api/stock/issues/requests/invalid?projectId=${w.projectId}`,
    `/api/stock/issues/requests/${body.requestId}?projectId=${w.projectId}&expectedOperatorId=invalid`]) {
    expect(ok(await call(w.app, w.supervisor, 'GET', path), 400).code).toBe('VALIDATION');
  }
});

it('replays a zero-value issue without inventing a journal or a second movement', async () => {
  const zeroItem = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'ZERO-' + randomUUID().slice(0, 8), name: 'Fictional zero cost item', category: 'material', uom: 'bag', gstBps: 0 }), 201).id;
  await w.db.insert(stockMovements).values({ projectId: w.projectId, itemId: zeroItem, date: today, type: 'GRN_IN', qty: '1', unitCostPaise: 0, valuePaise: 0, sourceType: 'opening', createdBy: w.owner.id });
  const body = intent({ itemId: zeroItem }), first = ok(await create(body), 201);
  expect(first.journalEntryId).toBeNull();
  expect(ok(await create(body), 201)).toEqual(first);
  expect(ok(await lookup(body.requestId))).toEqual(first);
  const rows = await w.db.select().from(stockMovements).where(eq(stockMovements.itemId, zeroItem));
  expect(rows.filter((r) => r.type === 'ISSUE')).toHaveLength(1);
});
