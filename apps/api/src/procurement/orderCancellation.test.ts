import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { systemAccount } from '../accounting/accounts.js';
import { parties } from '../db/schema/masters.js';
import { purchaseOrders } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let itemId: string;
let accountId: string;
let sequence = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  accountId = (await systemAccount(w.db, '2170')).id;
  itemId = read(await go(w.accountant, 'POST', '/api/items', { code: 'CANCELLATION-LINK', name: 'Fictional undelivered material', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId, ratePaise: 100, gstBps: 1800, preferredRank: 1, validFrom: date }), 201);
});
afterAll(async () => { await w?.ctx.close(); });
async function issued() {
  let po = read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: date, lines: [{ itemId, qty: '10', ratePaise: 100, gstBps: 1800 }] }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) po = read(await go(actor, 'POST', '/api/purchase-orders/' + po.id + '/' + action, {}));
  return po;
}
const cancel = (po: { id: string }) => go(w.manager, 'POST', '/api/purchase-orders/' + po.id + '/cancel', { comment: 'Fictional order no longer required' });
const billLine = (po: { lines: { id: string }[] }) => ({ description: 'Fictional ordered material', accountId, qty: '1', unit: 'bag', ratePaise: 100, gstBps: 1800, poLineId: po.lines[0]!.id });
const create = (po: any, kind: 'bill' | 'GRN') => kind === 'bill'
  ? go(w.accountant, 'POST', '/api/purchase-bills', { partyId: w.vendorId, projectId: w.projectId, billNo: 'CANCEL-LINK-' + (++sequence), billDate: date, placeOfSupply: '23', purchaseOrderId: po.id, lines: [billLine(po)] })
  : go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: date, lines: [{ poLineId: po.lines[0].id, receivedQty: '1' }] });
async function auditGate() {
  let locked!: () => void;
  let unlock!: () => void;
  const ready = new Promise<void>(resolve => { locked = resolve; });
  const release = new Promise<void>(resolve => { unlock = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); locked(); await release; });
  await ready;
  return async () => { unlock(); await holding; };
}
async function waitForAudit() {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_locks where relation='audit_log'::regclass and database=(select oid from pg_database where datname=current_database()) and mode='RowExclusiveLock' and not granted) as waiting`);
    if (state.rows[0]!.waiting) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('The first request did not reach its audit write');
}
async function waitForLockCount(count = 2) {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const state = await w.db.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (state.rows[0]!.count >= count) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('The competing request did not wait for the held order');
}
const getPo = (id: string) => go(w.accountant, 'GET', '/api/purchase-orders/' + id).then(r => read(r));

describe('Linking procurement drafts during order cancellation', () => {
  it.each(['bill', 'GRN'] as const)('refuses a linked %s draft when cancellation commits first', async kind => {
    const po = await issued();
    const release = await auditGate();
    const cancelling = Promise.resolve(cancel(po));
    let creating: Promise<Awaited<ReturnType<typeof go>>> | undefined;
    try {
      await waitForAudit();
      creating = Promise.resolve(create(po, kind));
      await waitForLockCount();
    } finally { await release(); }
    const [cancelled, refused] = await Promise.all([cancelling, creating!]);
    read(cancelled);
    expect(read(refused, kind === 'bill' ? 422 : 409).code).toBe(kind === 'bill' ? 'PO_NOT_ISSUED' : 'PO_NOT_OPEN');
    const current = await getPo(po.id);
    expect(current.status).toBe('cancelled');
    expect(current.bills).toEqual([]);
    expect(current.receipts).toEqual([]);
  });
  it.each(['bill', 'GRN'] as const)('refuses cancellation when a new %s draft commits first', async kind => {
    const po = await issued();
    const release = await auditGate();
    const creating = Promise.resolve(create(po, kind));
    let cancelling: Promise<Awaited<ReturnType<typeof go>>> | undefined;
    try {
      await waitForAudit();
      cancelling = Promise.resolve(cancel(po));
      await waitForLockCount();
    } finally { await release(); }
    const [created, refused] = await Promise.all([creating, cancelling!]);
    const draft = read(created, 201);
    expect(read(refused, 409).code).toBe(kind === 'bill' ? 'PO_HAS_BILLS' : 'PO_HAS_DRAFT_RECEIPTS');
    expect((await getPo(po.id)).status).toBe('posted');
    expect(read(await go(w.accountant, 'GET', (kind === 'bill' ? '/api/purchase-bills/' : '/api/grns/') + draft.id)).status).toBe('draft');
  });
  it('rolls back linking an unlinked bill if the order is concurrently cancelled', async () => {
    const po = await issued();
    const bill = read(await go(w.accountant, 'POST', '/api/purchase-bills', { partyId: w.vendorId, projectId: w.projectId, billNo: 'CANCEL-EDIT-' + (++sequence), billDate: date, placeOfSupply: '23', lines: [{ description: 'Fictional office bill', accountId: w.A['5800'], qty: '1', unit: 'no', ratePaise: 100, gstBps: 1800 }] }), 201);
    const release = await auditGate();
    const cancelling = Promise.resolve(cancel(po));
    let editing: Promise<Awaited<ReturnType<typeof go>>> | undefined;
    try {
      await waitForAudit();
      editing = Promise.resolve(go(w.accountant, 'PATCH', '/api/purchase-bills/' + bill.id, { purchaseOrderId: po.id, lines: [billLine(po)] }));
      await waitForLockCount();
    } finally { await release(); }
    read(await cancelling);
    expect(read(await editing!, 422).code).toBe('PO_NOT_ISSUED');
    const current = read(await go(w.accountant, 'GET', '/api/purchase-bills/' + bill.id));
    expect(current).toMatchObject({ status: 'draft', purchaseOrderId: null, lines: [{ accountId: w.A['5800'], poLineId: null }] });
    expect((await getPo(po.id)).bills).toEqual([]);
  });
  it('keeps a historical draft readable but refuses submission against a cancelled order', async () => {
    const po = await issued();
    const bill = read(await create(po, 'bill'), 201);
    // Model a record created by the older cancellation race. No normal API should produce it.
    await w.db.update(purchaseOrders).set({ status: 'cancelled' }).where(eq(purchaseOrders.id, po.id));
    expect(read(await go(w.accountant, 'POST', '/api/purchase-bills/' + bill.id + '/submit', {}), 422).code).toBe('PO_NOT_ISSUED');
    expect(read(await go(w.accountant, 'GET', '/api/purchase-bills/' + bill.id))).toMatchObject({ status: 'draft', purchaseOrderId: po.id, journalEntryId: null });
    expect(read(await go(w.accountant, 'POST', '/api/purchase-bills/' + bill.id + '/discard', {})).status).toBe('cancelled');
  });
  it('lets a draft delivery edit finish while submission waits for its order', async () => {
    const po = await issued();
    const grn = read(await create(po, 'GRN'), 201);
    let locked!: () => void;
    let unlock!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const release = new Promise<void>(resolve => { unlock = resolve; });
    const holding = w.db.transaction(async tx => {
      await tx.select({ id: purchaseOrders.id }).from(purchaseOrders).where(eq(purchaseOrders.id, po.id)).for('update');
      locked();
      await release;
    });
    await ready;
    const submitting = Promise.resolve(go(w.supervisor, 'POST', '/api/grns/' + grn.id + '/submit', {}));
    try {
      // Establish the submit request is blocked on its order before editing the delivery.
      await waitForLockCount(1);
      const editing = Promise.resolve(go(w.supervisor, 'PATCH', '/api/grns/' + grn.id, { notes: 'Fictional checked vehicle' }));
      let finished = false;
      void editing.then(() => { finished = true; });
      const deadline = Date.now() + 2500;
      while (!finished && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
      expect(finished, 'Editing an existing delivery must not wait for a shared order lock while holding its delivery row').toBe(true);
      read(await editing);
    } finally { unlock(); await holding; }
    expect(read(await submitting).status).toBe('posted');
    expect(read(await go(w.accountant, 'GET', '/api/grns/' + grn.id)).notes).toBe('Fictional checked vehicle');
  });
});
