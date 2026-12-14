import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import type { Tx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';
import { indents, purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { writeIndent } from '../test/indent.js';

let w: BillWorld;
let itemId: string;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, u, method, path, body);
beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  itemId = read(await go(w.accountant, 'POST', '/api/items', { code: 'RACE-MATERIAL', name: 'Fictional allocation material', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId, ratePaise: 10000, gstBps: 1800, preferredRank: 1, validFrom: date }), 201);
});
afterAll(async () => { await w?.ctx.close(); });
async function indent(qty = '100') {
  const v = read(await go(w.supervisor, 'POST', '/api/indents', { projectId: w.projectId, requiredBy: date, lines: [{ itemId, qty }] }), 201);
  read(await writeIndent(w, v));
  return read(await go(w.manager, 'POST', '/api/indents/' + v.id + '/approve', {}));
}
const line = (id: string, qty: string, observed?: string) => ({ itemId, qty, ratePaise: 10000, gstBps: 1800, indentLineId: id, ...(observed !== undefined ? { expectedOrderedQty: observed } : {}) });
const create = (lines: ReturnType<typeof line>[]) => go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: date, lines });
const getIndent = (id: string) => go(w.accountant, 'GET', '/api/indents/' + id).then(r => read(r));
async function issue(id: string) {
  let po: any;
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) po = read(await go(u, 'POST', '/api/purchase-orders/' + id + '/' + action, {}));
  return po;
}
async function partialClosed() {
  const ind = await indent();
  const draft = read(await create([line(ind.lines[0].id, '100')]), 201);
  const po = await issue(draft.id);
  let grn = read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: date, lines: [{ poLineId: po.lines[0].id, receivedQty: '40' }] }), 201);
  grn = read(await go(w.supervisor, 'POST', '/api/grns/' + grn.id + '/submit', {}));
  return { ind, po, grn };
}
const countOrders = async () => (await w.db.select({ id: purchaseOrders.id }).from(purchaseOrders)).length;
async function blockedByParent(id: string, operation: () => ReturnType<typeof go>, after?: (tx: Tx) => PromiseLike<unknown>) {
  let ready!: () => void;
  let release!: () => void;
  const locked = new Promise<void>(resolve => { ready = resolve; });
  const unlock = new Promise<void>(resolve => { release = resolve; });
  const holding = w.db.transaction(async tx => {
    await tx.select({ id: indents.id }).from(indents).where(eq(indents.id, id)).for('no key update');
    if (after) await after(tx);
    ready();
    await unlock;
  });
  await locked;
  const request = Promise.resolve(operation());
  let settled = false;
  void request.then(() => { settled = true; });
  try {
    const deadline = Date.now() + 2000;
    let waiting = false;
    while (Date.now() < deadline && !settled) {
      const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock') as waiting`);
      if (state.rows[0]!.waiting) { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(waiting, 'The order allocation waits for its parent indent').toBe(true);
  } finally { release(); await holding; }
  return request;
}

describe('Reviewed indent allocation', () => {
  it('lets only one of two equal remaining-quantity saves commit against the same snapshot', async () => {
    const { ind, po } = await partialClosed();
    read(await go(w.manager, 'POST', '/api/purchase-orders/' + po.id + '/short-close', { reason: 'Fictional supplier balance cancelled' }));
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('40.000');
    const before = await countOrders();
    const result = await Promise.all([create([line(ind.lines[0].id, '60', '40.000')]), create([line(ind.lines[0].id, '60', '40')])]);
    expect(result.map(r => r.statusCode).sort()).toEqual([201, 409]);
    expect(result.find(r => r.statusCode === 409)!.json().code).toBe('INDENT_ALLOCATION_CHANGED');
    expect(await countOrders()).toBe(before + 1);
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('100.000');
  });
  it('rolls back every line if a later observed allocation has changed', async () => {
    const first = await indent('10');
    const second = await indent('20');
    read(await create([line(second.lines[0].id, '5')]), 201);
    const count = await countOrders();
    const failed = read(await create([line(first.lines[0].id, '10', '0.000'), line(second.lines[0].id, '15', '0.000')]), 409);
    expect(failed.code).toBe('INDENT_ALLOCATION_CHANGED');
    expect(await countOrders()).toBe(count);
    expect((await getIndent(first.id)).lines[0].orderedQty).toBe('0.000');
    expect((await getIndent(second.id)).lines[0].orderedQty).toBe('5.000');
  });
  it('keeps fractional comparisons exact and permits a deliberately reviewed excess and legacy saves', async () => {
    const ind = await indent('10.001');
    read(await create([line(ind.lines[0].id, '0.125', '0.000')]), 201);
    expect(read(await create([line(ind.lines[0].id, '0.001', '0')]), 409).code).toBe('INDENT_ALLOCATION_CHANGED');
    read(await create([line(ind.lines[0].id, '20.002', '0.125')]), 201);
    read(await create([line(ind.lines[0].id, '3')]), 201);
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('23.127');
  });
  it('serializes opposite parent orders without deadlock', async () => {
    const a = await indent();
    const b = await indent();
    const result = await Promise.all([
      create([line(a.lines[0].id, '50', '0'), line(b.lines[0].id, '50', '0')]),
      create([line(b.lines[0].id, '50', '0'), line(a.lines[0].id, '50', '0')]),
    ]);
    expect(result.map(r => r.statusCode).sort()).toEqual([201, 409]);
    expect((await getIndent(a.id)).lines[0].orderedQty).toBe('50.000');
    expect((await getIndent(b.id)).lines[0].orderedQty).toBe('50.000');
  });
  it('waits for a concurrent indent cancellation and refuses its legacy create without writes', async () => {
    const ind = await indent();
    const count = await countOrders();
    const res = await blockedByParent(ind.id, () => create([line(ind.lines[0].id, '5')]), tx => tx.update(indents).set({ status: 'cancelled' }).where(eq(indents.id, ind.id)));
    expect(read(res, 422).code).toBe('BAD_INDENT_LINE');
    expect(await countOrders()).toBe(count);
  });
  it.each(['edit', 'remove', 'discard', 'cancel', 'short-close', 'GRN reversal'] as const)('locks the same parent before %s changes its allocation', async change => {
    const ind = await indent();
    let po = read(await create([line(ind.lines[0].id, '100')]), 201);
    let grn: any;
    if (change === 'cancel' || change === 'short-close' || change === 'GRN reversal') po = await issue(po.id);
    if (change === 'GRN reversal') {
      grn = read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: date, lines: [{ poLineId: po.lines[0].id, receivedQty: '40' }] }), 201);
      read(await go(w.supervisor, 'POST', '/api/grns/' + grn.id + '/submit', {}));
      read(await go(w.manager, 'POST', '/api/purchase-orders/' + po.id + '/short-close', { reason: 'Fictional supply stopped' }));
    }
    const res = await blockedByParent(ind.id, () => {
      if (change === 'GRN reversal') return go(w.owner, 'POST', '/api/grns/' + grn.id + '/cancel', { reason: 'Fictional delivery reversal', date });
      if (change === 'edit' || change === 'remove') return go(w.accountant, 'PATCH', '/api/purchase-orders/' + po.id, { expectedUpdatedAt: po.updatedAt, lines: [change === 'edit' ? line(ind.lines[0].id, '60') : { itemId, qty: '60', ratePaise: 10000, gstBps: 1800 }] });
      return go(change === 'discard' ? w.accountant : w.manager, 'POST', '/api/purchase-orders/' + po.id + '/' + change, change === 'cancel' ? { comment: 'Fictional cancellation' } : change === 'short-close' ? { reason: 'Fictional short close' } : {});
    });
    read(res);
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe(change === 'edit' ? '60.000' : '0.000');
  });
  it('rejects a stale draft edit without replacing the saved lines', async () => {
    const ind = await indent();
    const po = read(await create([line(ind.lines[0].id, '10', '0')]), 201);
    const edited = read(await go(w.accountant, 'PATCH', '/api/purchase-orders/' + po.id, { expectedUpdatedAt: po.updatedAt, lines: [line(ind.lines[0].id, '20', '10.000')] }));
    const stale = read(await go(w.accountant, 'PATCH', '/api/purchase-orders/' + po.id, { expectedUpdatedAt: edited.updatedAt, lines: [line(ind.lines[0].id, '30', '10')] }), 409);
    expect(stale.code).toBe('INDENT_ALLOCATION_CHANGED');
    expect(read(await go(w.accountant, 'GET', '/api/purchase-orders/' + po.id)).lines[0].qty).toBe('20.000');
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('20.000');
  });
  it('detects a changed allocation after a cancellation and accepts an explicitly refreshed save', async () => {
    const ind = await indent();
    const po = read(await create([line(ind.lines[0].id, '30', '0')]), 201);
    read(await go(w.accountant, 'POST', '/api/purchase-orders/' + po.id + '/discard', {}));
    expect(read(await create([line(ind.lines[0].id, '10', '30')]), 409).code).toBe('INDENT_ALLOCATION_CHANGED');
    read(await create([line(ind.lines[0].id, '10', '0.000')]), 201);
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('10.000');
  });
  it('refuses a concurrent parent move before acquiring a new lock out of order', async () => {
    const a = await indent();
    const b = await indent();
    const po = read(await create([line(a.lines[0].id, '10')]), 201);
    const res = await blockedByParent(a.id,
      () => go(w.accountant, 'PATCH', '/api/purchase-orders/' + po.id, { expectedUpdatedAt: po.updatedAt, notes: 'Retain after reviewing the moved order' }),
      tx => tx.update(purchaseOrderLines).set({ indentLineId: b.lines[0].id }).where(eq(purchaseOrderLines.poId, po.id)));
    expect(read(res, 409).code).toBe('INDENT_ALLOCATION_CHANGED');
    const current = read(await go(w.accountant, 'GET', '/api/purchase-orders/' + po.id));
    expect(current.notes).toBeNull();
    expect(current.lines[0].indentLineId).toBe(b.lines[0].id);
    read(await go(w.accountant, 'PATCH', '/api/purchase-orders/' + po.id, { expectedUpdatedAt: current.updatedAt, notes: 'Reviewed the moved order' }));
    expect((await getIndent(a.id)).lines[0].orderedQty).toBe('0.000');
    expect((await getIndent(b.id)).lines[0].orderedQty).toBe('10.000');
  });
  it('reads and reviews an aggregate wider than the permitted quantity of any individual order line', async () => {
    const ind = await indent();
    const id = ind.lines[0].id;
    const huge = (qty: string, expected?: string) => ({ ...line(id, qty, expected), ratePaise: 1 });
    read(await create([huge('60000000000.123', '0')]), 201);
    read(await create([huge('60000000000.456', '60000000000.123')]), 201);
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('120000000000.579');
    const list = read(await go(w.accountant, 'GET', '/api/indents'));
    expect(list.find((row: { id: string }) => row.id === ind.id).orderStatus).toBe('ordered');
    read(await create([huge('0.001')]), 201);
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('120000000000.580');
    read(await create([huge('1', '120000000000.580')]), 201);
    expect(read(await create([huge('1', '120000000000.580')]), 409).code).toBe('INDENT_ALLOCATION_CHANGED');
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('120000000001.580');
    read(await create([huge('120000000000.579')]), 400);
    read(await create([huge('1', '120000000001.5801')]), 400);
    read(await create([huge('1', '9'.repeat(32))]), 400);
  });
  it('rejects negative or overprecise review quantities and a review token without an indent', async () => {
    const ind = await indent();
    for (const value of ['-1', '0.0001', '', 'NaN']) read(await create([line(ind.lines[0].id, '1', value)]), 400);
    read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: date, lines: [{ itemId, qty: '1', ratePaise: 10000, gstBps: 1800, expectedOrderedQty: '0' }] }), 400);
  });
});

describe('Saved purchase order revisions', () => {
  const order = async () => {
    const ind = await indent();
    const draft = read(await create([line(ind.lines[0].id, '10')]), 201);
    return { ind, id: draft.id as string, stamp: draft.updatedAt as string, path: '/api/purchase-orders/' + draft.id };
  };
  const edits = async (id: string) => {
    const result = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity='purchase_orders' and entity_id=${id} and action='update'`);
    return result.rows[0]!.n;
  };
  // Code check 14 Dec, I-2: a tab opened before the revision check sends no version.
  // Like vouchers, RA bills and wastage it keeps the earlier behaviour; a sent version is enforced.
  it('accepts a versionless edit from an older tab and still enforces a version when one is sent', async () => {
    const { id, path, stamp } = await order();
    const before = read(await go(w.accountant, 'GET', path));
    const saved = read(await go(w.accountant, 'PATCH', path, { notes: 'Earlier browser' }));
    expect(saved.notes).toBe('Earlier browser');
    expect(saved.lines.map((l: { qty: string }) => l.qty)).toEqual(before.lines.map((l: { qty: string }) => l.qty));
    expect(Date.parse(saved.updatedAt)).toBeGreaterThan(Date.parse(stamp));
    expect(await edits(id)).toBe(1);
    expect(read(await go(w.accountant, 'PATCH', path, { expectedUpdatedAt: stamp, notes: 'Stale tab' }), 409).code).toBe('PO_DRAFT_CHANGED');
    expect(read(await go(w.accountant, 'GET', path)).notes).toBe('Earlier browser');
    expect(await edits(id)).toBe(1);
  });
  it('does not replace revised terms or ordered quantities with a stale full-form save', async () => {
    const { id, path, stamp, ind } = await order();
    const first = read(await go(w.accountant, 'PATCH', path, {
      expectedUpdatedAt: stamp, terms: 'Revised supplier terms', lines: [line(ind.lines[0].id, '25')],
    }));
    const outdated = await go(w.accountant, 'PATCH', path, {
      expectedUpdatedAt: stamp, terms: 'Earlier offer', lines: [line(ind.lines[0].id, '80')],
    });
    expect(read(outdated, 409).code).toBe('PO_DRAFT_CHANGED');
    expect(read(await go(w.accountant, 'GET', path))).toMatchObject({ terms: 'Revised supplier terms', updatedAt: first.updatedAt, lines: first.lines });
    expect((await getIndent(ind.id)).lines[0].orderedQty).toBe('25.000');
    expect(await edits(id)).toBe(1);
    const next = read(await go(w.accountant, 'PATCH', path, { expectedUpdatedAt: first.updatedAt, notes: 'Reviewed quote' }));
    expect(next.terms).toBe(first.terms);
    expect(next.lines[0].qty).toBe('25.000');
    expect(await edits(id)).toBe(2);
  });
  it('allows only one competing save of the same version and audits it once', async () => {
    const { id, path, stamp } = await order();
    const responses = await Promise.all(['Earlier supplier discussion', 'Later discussion'].map(notes =>
      go(w.accountant, 'PATCH', path, { expectedUpdatedAt: stamp, notes })));
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const winner = read(responses.find(r => r.statusCode === 200)!);
    expect(read(responses.find(r => r.statusCode === 409)!, 409).code).toBe('PO_DRAFT_CHANGED');
    expect(read(await go(w.accountant, 'GET', path))).toMatchObject({ notes: winner.notes, updatedAt: winner.updatedAt });
    expect(await edits(id)).toBe(1);
  });
  it('rechecks the reviewed version after waiting for the parent lock', async () => {
    const { id, path, stamp, ind } = await order();
    const result = await blockedByParent(ind.id,
      () => go(w.accountant, 'PATCH', path, { expectedUpdatedAt: stamp, notes: 'Waiting editor' }),
      tx => tx.update(purchaseOrders).set({ notes: 'Earlier save', updatedAt: new Date(Date.parse(stamp) + 1) }).where(eq(purchaseOrders.id, id)));
    expect(read(result, 409).code).toBe('PO_DRAFT_CHANGED');
    expect(read(await go(w.accountant, 'GET', path)).notes).toBe('Earlier save');
    expect(await edits(id)).toBe(0);
  });
  it('advances the revision even if the prior timestamp is ahead of the server clock', async () => {
    const { id, path } = await order();
    const nextMinute = new Date(Date.now() + 60000);
    await w.db.update(purchaseOrders).set({ updatedAt: nextMinute }).where(eq(purchaseOrders.id, id));
    const updated = read(await go(w.accountant, 'PATCH', path, { expectedUpdatedAt: nextMinute.toISOString(), notes: 'Clock correction' }));
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(nextMinute.valueOf());
  });
  it('advances every revision when a submitted order is verified and returned for changes', async () => {
    const { id, path } = await order();
    const original = new Date(Date.now() + 60000);
    await w.db.update(purchaseOrders).set({ updatedAt: original }).where(eq(purchaseOrders.id, id));
    let previous = original.valueOf();
    for (const [actor, step] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'reject']] as const) {
      read(await go(actor, 'POST', path + '/' + step, step === 'reject' ? { comment: 'Review supplier terms' } : {}));
      const revised = read(await go(w.accountant, 'GET', path));
      expect(Date.parse(revised.updatedAt), step).toBeGreaterThan(previous);
      previous = Date.parse(revised.updatedAt);
    }
    expect(read(await go(w.accountant, 'PATCH', path, { expectedUpdatedAt: original.toISOString(), notes: 'Before submission' }), 409).code).toBe('PO_DRAFT_CHANGED');
    read(await go(w.accountant, 'PATCH', path, { expectedUpdatedAt: new Date(previous).toISOString(), notes: 'After review' }));
    expect(await edits(id)).toBe(1);
  });
  it('keeps the creator and draft guards authoritative for old and current clients', async () => {
    const { path, stamp } = await order();
    for (const body of [{ notes: 'Changed' }, { notes: 'Changed', expectedUpdatedAt: stamp }]) {
      expect(read(await go(w.manager, 'PATCH', path, body), 403).code).toBe('FORBIDDEN');
    }
    read(await go(w.accountant, 'POST', path + '/submit', {}));
    expect(read(await go(w.accountant, 'PATCH', path, { notes: 'Draft from before submission', expectedUpdatedAt: stamp }), 409).code).toBe('NOT_EDITABLE');
  });
});
