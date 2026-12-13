import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { grns } from '../db/schema/procurement.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let itemId: string;
const today = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  itemId = ok(await go(w.accountant, 'POST', '/api/items', { code: 'GRN-REQUEST-ITEM', name: 'Fictional recoverable cement', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  ok(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId, ratePaise: 10000, gstBps: 1800, preferredRank: 1, validFrom: today }), 201);
});
afterAll(async () => { await w?.ctx.close(); });
async function order(projectId = w.projectId) {
  let po = ok(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId, poDate: today, lines: [{ itemId, qty: '10', ratePaise: 10000, gstBps: 1800 }] }), 201);
  for (const [actor, verb] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    po = ok(await go(actor, 'POST', '/api/purchase-orders/' + po.id + '/' + verb, {}));
  return po;
}
const intent = (po: any, requestId = randomUUID()) => ({
  purchaseOrderId: po.id, requestId, grnDate: today, challanNo: 'DELIVERY-15', vehicleNo: 'mp04 aa1234', notes: 'Fictional arrival',
  lines: [{ poLineId: po.lines[0].id, receivedQty: '10', rejectedQty: '1', rejectReason: 'Broken bag' }],
});
const create = (body: unknown, actor = w.supervisor) => go(actor, 'POST', '/api/grns', body);
const lookup = (id: string, poId: string, actor = w.supervisor) => go(actor, 'GET', '/api/grns/requests/' + id + '?purchaseOrderId=' + poId);
async function counts(id: string) {
  const result = await w.db.execute<{ drafts: number; audits: number; stock: number; journals: number }>(sql`
    select
      (select count(*)::int from grns where purchase_order_id=${id}) as drafts,
      (select count(*)::int from audit_log where entity='grns' and action='create' and entity_id in (select id::text from grns where purchase_order_id=${id})) as audits,
      (select count(*)::int from stock_movements where source_type='grn' and source_id in (select id from grns where purchase_order_id=${id})) as stock,
      (select count(*)::int from journal_entries where source_type='grn' and source_id in (select id from grns where purchase_order_id=${id})) as journals`);
  return result.rows[0];
}
async function gate() {
  let ready!: () => void, release!: () => void;
  const locked = new Promise<void>(resolve => { ready = resolve; });
  const free = new Promise<void>(resolve => { release = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await free; });
  await locked;
  return async () => { release(); await holding; };
}
async function waitForLock(count: number) {
  const until = Date.now() + 2500;
  while (Date.now() < until) {
    const result = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (result.rows[0]!.n >= count) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('The test requests did not wait at the fixture gate');
}

describe('Delivery creation request recovery', () => {
  it('retains the original draft after a lost creation reply and normalizes equivalent quantities', async () => {
    const po = await order(), body = intent(po);
    const first = ok(await create(body), 201);
    const replay = ok(await create({ ...body, requestId: body.requestId.toUpperCase(), purchaseOrderId: po.id.toUpperCase(), vehicleNo: 'MP04 AA1234', lines: [{ ...body.lines[0], receivedQty: '10.000', rejectedQty: '1.000' }] }));
    expect(replay).toMatchObject({ id: first.id, replayed: true, status: 'draft' });
    expect(ok(await lookup(body.requestId, po.id)).delivery).toMatchObject({ id: first.id, status: 'draft' });
    expect(await counts(po.id)).toEqual({ drafts: 1, audits: 1, stock: 0, journals: 0 });
    expect(first).not.toHaveProperty('requestId');
    expect(first).not.toHaveProperty('requestFingerprint');
  });
  it('serializes concurrent creates using one request key', async () => {
    const po = await order(), body = intent(po);
    const responses = await Promise.all(Array.from({ length: 6 }, () => create(body)));
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 200, 200, 200, 200, 201]);
    expect(new Set(responses.map(r => r.json().id)).size).toBe(1);
    expect(await counts(po.id)).toEqual({ drafts: 1, audits: 1, stock: 0, journals: 0 });
  });
  it('makes exact lookup wait for in-flight creation before answering', async () => {
    const po = await order(), body = intent(po);
    const release = await gate();
    const creating = create(body);
    let reading: ReturnType<typeof lookup> | undefined;
    try { await waitForLock(1); reading = lookup(body.requestId, po.id); await waitForLock(2); }
    finally { await release(); }
    const first = ok(await creating, 201);
    expect(ok(await reading!).delivery).toMatchObject({ id: first.id });
  });
  it.each(['notes', 'quantity', 'order'] as const)('refuses reuse with a different %s', async change => {
    const po = await order(), body = intent(po);
    const first = ok(await create(body), 201);
    const changed = change === 'order' ? intent(await order(), body.requestId) :
      change === 'notes' ? { ...body, notes: 'Changed arrival' } : { ...body, lines: [{ ...body.lines[0], receivedQty: '9' }] };
    expect(ok(await create(changed), 409).code).toBe('GRN_REQUEST_CHANGED');
    expect(ok(await go(w.supervisor, 'GET', '/api/grns/' + first.id))).toMatchObject({ notes: body.notes, lines: [{ receivedQty: '10.000' }] });
    expect(await counts(po.id)).toEqual({ drafts: 1, audits: 1, stock: 0, journals: 0 });
  });
  it('returns a posted delivery even once the order is fully received and never posts it twice', async () => {
    const po = await order(), body = { ...intent(po), lines: [{ poLineId: po.lines[0].id, receivedQty: '10', rejectedQty: '0' }] };
    const first = ok(await create(body), 201);
    const posted = ok(await go(w.supervisor, 'POST', '/api/grns/' + first.id + '/submit', {}));
    expect(ok(await go(w.owner, 'GET', '/api/purchase-orders/' + po.id)).receiptStatus).toBe('received');
    const before = await counts(po.id);
    expect(ok(await create(body))).toMatchObject({ id: first.id, docNo: posted.docNo, status: 'posted', replayed: true });
    expect(ok(await lookup(body.requestId, po.id)).delivery).toMatchObject({ id: first.id, status: 'posted' });
    expect(await counts(po.id)).toEqual(before);
  });
  it.each(['discard', 'cancel'] as const)('keeps a request consumed after %s and returns its actual status', async action => {
    const po = await order(), body = intent(po), first = ok(await create(body), 201);
    if (action === 'cancel') ok(await go(w.supervisor, 'POST', '/api/grns/' + first.id + '/submit', {}));
    ok(await go(action === 'cancel' ? w.owner : w.supervisor, 'POST', '/api/grns/' + first.id + '/' + action,
      action === 'cancel' ? { reason: 'Fictional wrong delivery' } : {}));
    const before = await counts(po.id);
    expect(ok(await create(body))).toMatchObject({ id: first.id, status: 'cancelled', replayed: true });
    expect(ok(await lookup(body.requestId, po.id)).delivery).toMatchObject({ id: first.id, status: 'cancelled' });
    expect(await counts(po.id)).toEqual(before);
  });
  it('returns an explicit absent result with no-store and validates the required order query', async () => {
    const po = await order(), id = randomUUID();
    const response = await lookup(id, po.id);
    expect(ok(response)).toEqual({ delivery: null });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(ok(await go(w.supervisor, 'GET', '/api/grns/requests/' + id), 400).code).toBe('VALIDATION');
    expect(ok(await lookup('invalid', po.id), 400).code).toBe('VALIDATION');
  });
  it('separates creator identity and purchase order scope', async () => {
    const po = await order(), other = await order(), body = intent(po);
    const first = ok(await create(body), 201);
    expect(ok(await lookup(body.requestId, po.id, w.manager))).toEqual({ delivery: null });
    expect(ok(await lookup(body.requestId, other.id))).toEqual({ delivery: null });
    const independent = ok(await create(body, w.manager), 201);
    expect(independent.id).not.toBe(first.id);
    expect(ok(await lookup(body.requestId, po.id, w.manager)).delivery).toMatchObject({ id: independent.id });
  });
  it('redacts money on supervisor replay and refuses new or recovered access after reassignment', async () => {
    const po = await order(), body = intent(po), first = ok(await create(body), 201);
    const replay = ok(await create(body));
    expect(replay).not.toHaveProperty('acceptedValuePaise');
    expect(replay.lines[0]).not.toHaveProperty('ratePaise');
    expect(replay.lines[0]).not.toHaveProperty('valuePaise');
    const lookupDetail = ok(await lookup(body.requestId, po.id)).delivery;
    expect(lookupDetail).not.toHaveProperty('acceptedValuePaise');
    const reassigned = await w.app.inject({ method: 'PUT', url: '/api/users/' + w.supervisor.id + '/projects',
      headers: { authorization: 'Bearer ' + w.owner.token }, payload: { projectIds: [w.otherProjectId] } });
    ok(reassigned);
    try {
      expect(ok(await create(body), 403).code).toBe('PROJECT_FORBIDDEN');
      expect(ok(await lookup(body.requestId, po.id), 403).code).toBe('PROJECT_FORBIDDEN');
      expect(ok(await lookup(randomUUID(), po.id), 403).code).toBe('PROJECT_FORBIDDEN');
      expect(ok(await go(w.supervisor, 'GET', '/api/grns/' + first.id), 403).code).toBe('FORBIDDEN');
    } finally {
      ok(await w.app.inject({ method: 'PUT', url: '/api/users/' + w.supervisor.id + '/projects',
        headers: { authorization: 'Bearer ' + w.owner.token }, payload: { projectIds: [w.projectId] } }));
    }
  });
  it('keeps legacy creation independent and refuses request identity changes through PATCH', async () => {
    const po = await order(), { requestId: _request, ...legacy } = intent(po);
    const a = ok(await create(legacy), 201), b = ok(await create(legacy), 201);
    expect(a.id).not.toBe(b.id);
    expect(ok(await go(w.supervisor, 'PATCH', '/api/grns/' + a.id, { requestId: randomUUID(), notes: 'Change' }), 400).code).toBe('VALIDATION');
  });
  it('does not overwrite a later draft edit when the original creation request is replayed', async () => {
    const po = await order(), body = intent(po), first = ok(await create(body), 201);
    ok(await go(w.supervisor, 'PATCH', '/api/grns/' + first.id, {
      notes: 'Count corrected after arrival', lines: [{ poLineId: po.lines[0].id, receivedQty: '8', rejectedQty: '0' }],
    }));
    const before = await counts(po.id);
    expect(ok(await create(body))).toMatchObject({
      id: first.id, replayed: true, notes: 'Count corrected after arrival', lines: [{ receivedQty: '8.000' }],
    });
    expect(await counts(po.id)).toEqual(before);
  });
  it('keeps unrelated requests independent while another draft awaits its audit write', async () => {
    const po = await order(), firstBody = intent(po), secondBody = intent(po);
    const release = await gate();
    const first = create(firstBody), second = create(secondBody);
    try {
      const until = Date.now() + 2500;
      let waiting = 0;
      while (Date.now() < until) {
        const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_locks where relation='audit_log'::regclass and database=(select oid from pg_database where datname=current_database()) and mode='RowExclusiveLock' and not granted`);
        waiting = rows.rows[0]!.n;
        if (waiting >= 2) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(2);
    } finally { await release(); }
    expect(ok(await first, 201).id).not.toBe(ok(await second, 201).id);
  });
  it('leaves an invalid first request unconsumed and permits its corrected retry', async () => {
    const po = await order(), body = intent(po);
    expect(ok(await create({ ...body, grnDate: '2000-01-01' }), 422).code).toBe('BAD_DATE');
    expect(ok(await lookup(body.requestId, po.id))).toEqual({ delivery: null });
    ok(await create(body), 201);
    expect((await counts(po.id))!.drafts).toBe(1);
  });
  it('returns the discarded draft even after its order is cancelled', async () => {
    const po = await order(), body = intent(po), first = ok(await create(body), 201);
    ok(await go(w.supervisor, 'POST', '/api/grns/' + first.id + '/discard', {}));
    ok(await go(w.manager, 'POST', '/api/purchase-orders/' + po.id + '/cancel', { comment: 'Fictional supply cancelled' }));
    expect(ok(await create(body))).toMatchObject({ id: first.id, status: 'cancelled', replayed: true });
    expect(ok(await lookup(body.requestId, po.id)).delivery).toMatchObject({ id: first.id, status: 'cancelled' });
    expect((await counts(po.id))!.drafts).toBe(1);
  });
  it('enforces the paired creation identity and unique operator request in the database', async () => {
    const po = await order(), first = ok(await create(intent(po)), 201);
    const { requestId: _key, ...legacy } = intent(po);
    const second = ok(await create(legacy), 201);
    for (const set of [
      { requestId: randomUUID(), requestFingerprint: null },
      { requestId: null, requestFingerprint: 'a'.repeat(64) },
      { requestId: randomUUID(), requestFingerprint: 'broken' },
    ]) {
      await expect(w.db.transaction(tx => tx.update(grns).set(set).where(eq(grns.id, second.id)))).rejects.toThrow();
    }
    const [row] = await w.db.select({ requestId: grns.requestId, requestFingerprint: grns.requestFingerprint }).from(grns).where(eq(grns.id, first.id));
    await expect(w.db.transaction(tx => tx.update(grns).set(row!).where(eq(grns.id, second.id)))).rejects.toThrow();
  });
  it('does not permit accountants to create or discover a delivery request', async () => {
    const po = await order(), body = intent(po);
    expect(ok(await create(body, w.accountant), 403).code).toBe('FORBIDDEN');
    expect(ok(await lookup(body.requestId, po.id, w.accountant), 403).code).toBe('FORBIDDEN');
  });
});

describe('arrival date and actual stock', () => {
  const day = (n: number) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  it('rejects a future arrival before allocating a draft or consuming its retry key', async () => {
    const po = await order(), body = intent(po);
    expect(ok(await create({ ...body, grnDate: day(1) }), 422).code).toBe('FUTURE_DATE');
    expect(await counts(po.id)).toEqual({ drafts: 0, audits: 0, stock: 0, journals: 0 });
    expect(ok(await create(body), 201)).toMatchObject({ grnDate: today, status: 'draft' });
  });
  it('keeps the actual date when a later edit is in the future', async () => {
    const po = await order(), draft = ok(await create(intent(po)), 201), path = '/api/grns/' + draft.id;
    expect(ok(await go(w.supervisor, 'PATCH', path, { grnDate: day(1) }), 422).code).toBe('FUTURE_DATE');
    expect(ok(await go(w.supervisor, 'GET', path))).toMatchObject({ grnDate: today, status: 'draft' });
  });
  for (const refused of [false, true]) {
    it('rechecks a previously saved future date before posting, all goods refused = ' + refused, async () => {
      const po = await order(), body = intent(po);
      if (refused) body.lines[0]!.rejectedQty = '10';
      const draft = ok(await create(body), 201), path = '/api/grns/' + draft.id;
      // Fixture from an older client, before the date rule was enforced.
      await w.db.update(grns).set({ grnDate: day(1) }).where(eq(grns.id, draft.id));
      const response = await go(w.supervisor, 'POST', path + '/submit', {});
      const actual = await counts(po.id);
      expect({ status: response.statusCode, ...actual }).toEqual({ status: 422, drafts: 1, audits: 1, stock: 0, journals: 0 });
      expect(response.json().code).toBe('FUTURE_DATE');
      expect(ok(await go(w.supervisor, 'GET', path))).toMatchObject({ docNo: null, grnDate: day(1), status: 'draft' });
      expect(ok(await go(w.accountant, 'GET', '/api/purchase-orders/' + po.id)).receiptStatus).toBe('open');
      const fixed = ok(await go(w.supervisor, 'PATCH', path, { grnDate: today, expectedGrnDate: day(1) }));
      expect(fixed).toMatchObject({ id: draft.id, status: 'draft', grnDate: today, notes: body.notes });
      expect(ok(await go(w.supervisor, 'PATCH', path, { grnDate: today, expectedGrnDate: day(1) }), 409).code).toBe('GRN_DATE_CHANGED');
      expect(ok(await go(w.supervisor, 'POST', path + '/submit', {}))).toMatchObject({ status: 'posted', grnDate: today });
      expect(await counts(po.id)).toMatchObject({ stock: refused ? 0 : 1, journals: refused ? 0 : 1 });
    });
  }
  it('will not let a second tab correct a delivery against an earlier date', async () => {
    const po = await order(), draft = ok(await create(intent(po)), 201);
    const r = await go(w.supervisor, 'PATCH', '/api/grns/' + draft.id, { grnDate: today, expectedGrnDate: day(1) });
    expect(ok(r, 409).code).toBe('GRN_DATE_CHANGED');
  });
});

it('holds a stale post when the saved delivery date changed before confirmation', async () => {
  const po = await order(), draft = ok(await create(intent(po)), 201);
  const old = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const path = '/api/grns/' + draft.id + '/submit';
  expect(ok(await go(w.supervisor, 'POST', path, { expectedGrnDate: old }), 409).code).toBe('GRN_DATE_CHANGED');
  expect(await counts(po.id)).toEqual({ drafts: 1, audits: 1, stock: 0, journals: 0 });
  expect(ok(await go(w.supervisor, 'POST', path, { expectedGrnDate: today }))).toMatchObject({ status: 'posted', grnDate: today });
});

describe('delivery revision under the draft lock', () => {
  function send(id: string, revision: string, patch?: Record<string, unknown>) {
    return w.app.inject({
      method: patch ? 'PATCH' : 'POST', url: '/api/grns/' + id + (patch ? '' : '/submit'),
      headers: { authorization: 'Bearer ' + w.supervisor.token, 'if-match': JSON.stringify(revision) },
      payload: { expectedGrnDate: today, ...patch },
    });
  }
  it('rejects stale edits and posting after quantities change on the same day', async () => {
    const po = await order(), body = intent(po);
    const draft = ok(await create(body), 201);
    body.lines[0]!.receivedQty = '7';
    const saved = ok(await send(draft.id, draft.updatedAt, { lines: body.lines }));
    expect(saved.updatedAt).not.toBe(draft.updatedAt);
    expect(ok(await send(draft.id, draft.updatedAt, { notes: 'Stale' }), 409).code).toBe('GRN_CHANGED');
    expect(ok(await send(draft.id, draft.updatedAt), 409).code).toBe('GRN_CHANGED');
    expect(await counts(po.id)).toEqual({ drafts: 1, audits: 1, stock: 0, journals: 0 });
    expect(ok(await send(draft.id, saved.updatedAt))).toMatchObject({ status: 'posted', notes: body.notes, lines: [{ acceptedQty: '6.000' }] });
  });
  it('accepts only one of two concurrent changes to the same reviewed delivery', async () => {
    const po = await order(), draft = ok(await create(intent(po)), 201);
    const writes = await Promise.all(['first', 'second'].map(notes => send(draft.id, draft.updatedAt, { notes })));
    expect(writes.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(writes.find(r => r.statusCode === 409)!.json().code).toBe('GRN_CHANGED');
    expect(ok(await go(w.supervisor, 'GET', '/api/grns/' + draft.id)).notes).toBe(writes.find(r => r.statusCode === 200)!.json().notes);
  });
});
