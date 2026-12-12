import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { numberSeries } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { purchaseOrders, vendorItems } from '../db/schema/procurement.js';
import { addDays } from '../sales/common.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let sequence = 0;
const today = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
});
afterAll(async () => { await w?.ctx.close(); });
async function mappedItem(validFrom = today) {
  const item = read(await go(w.accountant, 'POST', '/api/items', { code: 'EFFECTIVE-' + (++sequence), name: 'Fictional effective material ' + sequence, category: 'material', uom: 'bag', gstBps: 1800 }), 201);
  const mapping = read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId: item.id, ratePaise: 39000, gstBps: 1800, preferredRank: 1, validFrom }), 201);
  return { item, mapping };
}
async function verifiedOrder(itemIds: string[], poDate = today) {
  const po = read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate, lines: itemIds.map(itemId => ({ itemId, qty: '10', ratePaise: 40000, gstBps: 1800 })) }), 201);
  read(await go(w.accountant, 'POST', '/api/purchase-orders/' + po.id + '/submit', {}));
  return read(await go(w.manager, 'POST', '/api/purchase-orders/' + po.id + '/verify', {}));
}
const approve = (id: string) => go(w.owner, 'POST', '/api/purchase-orders/' + id + '/approve', {});
async function unchanged(poId: string) {
  const po = read(await go(w.accountant, 'GET', '/api/purchase-orders/' + poId));
  expect(po).toMatchObject({ status: 'verified', docNo: null, issuedAt: null });
  expect(po.history.some((row: { action: string }) => row.action === 'approve')).toBe(false);
  return po;
}
const series = () => w.db.select().from(numberSeries).orderBy(numberSeries.prefix, numberSeries.fy);

describe('Supplier rate effective date at purchase order issue', () => {
  it('rejects a future rate without taking a number and permits correction on the same verified order', async () => {
    const start = addDays(today, 10);
    const { item, mapping } = await mappedItem(start);
    const po = await verifiedOrder([item.id]);
    const numbering = await series();
    const failure = read(await approve(po.id), 422);
    expect(failure.code).toBe('VENDOR_RATE_NOT_EFFECTIVE');
    expect(failure.message).toContain(item.name);
    expect(failure.message).toContain(start);
    expect(await series()).toEqual(numbering);
    await unchanged(po.id);
    read(await go(w.accountant, 'PATCH', '/api/vendor-items/' + mapping.id, { validFrom: today }));
    const issued = read(await approve(po.id));
    expect(issued).toMatchObject({ status: 'posted', receiptStatus: 'open' });
    expect(issued.docNo).toMatch(/^PO\//);
    expect(issued.lines[0].ratePaise).toBe(40000);
  });
  it.each([['earlier', -1, 422], ['exact', 0, 200], ['later', 1, 200]] as const)('compares the %s purchase order date to the start inclusively', async (_, days, expected) => {
    const { item } = await mappedItem(today);
    const po = await verifiedOrder([item.id], addDays(today, days));
    const result = read(await approve(po.id), expected);
    if (expected === 422) {
      expect(result.code).toBe('VENDOR_RATE_NOT_EFFECTIVE');
      await unchanged(po.id);
    } else expect(result.lines[0].ratePaise).toBe(40000);
  });
  it('checks every item and rolls back a multi-item issue when one rate starts later', async () => {
    const valid = await mappedItem(addDays(today, -20));
    const future = await mappedItem(addDays(today, 2));
    const po = await verifiedOrder([valid.item.id, future.item.id]);
    const numbering = await series();
    const result = read(await approve(po.id), 422);
    expect(result.code).toBe('VENDOR_RATE_NOT_EFFECTIVE');
    expect(result.message).toContain(future.item.name);
    expect(result.message).not.toContain(valid.item.name);
    expect(await series()).toEqual(numbering);
    const draft = await unchanged(po.id);
    expect(draft.lines.map((row: { qty: string }) => row.qty)).toEqual(['10.000', '10.000']);
  });
  it('preserves missing and inactive mapping errors', async () => {
    const { item, mapping } = await mappedItem(addDays(today, 1));
    const po = await verifiedOrder([item.id]);
    read(await go(w.accountant, 'PATCH', '/api/vendor-items/' + mapping.id, { active: false }));
    expect(read(await approve(po.id), 422).code).toBe('VENDOR_ITEM_NOT_MAPPED');
    await unchanged(po.id);
    await w.db.delete(vendorItems).where(eq(vendorItems.id, mapping.id));
    expect(read(await approve(po.id), 422).code).toBe('VENDOR_ITEM_NOT_MAPPED');
    await unchanged(po.id);
  });
  it('leaves an already issued order unchanged when its supplier rate is forward dated', async () => {
    const { item, mapping } = await mappedItem(today);
    const po = read(await approve((await verifiedOrder([item.id])).id));
    read(await go(w.accountant, 'PATCH', '/api/vendor-items/' + mapping.id, { validFrom: addDays(today, 90), ratePaise: 80000 }));
    const after = read(await go(w.accountant, 'GET', '/api/purchase-orders/' + po.id));
    expect(after).toMatchObject({ status: 'posted', docNo: po.docNo, issuedAt: po.issuedAt, lines: [{ ratePaise: 40000 }] });
  });
  it('waits for a concurrent forward-date edit and refuses the newly invalid rate', async () => {
    const { item, mapping } = await mappedItem(today);
    const po = await verifiedOrder([item.id]);
    let locked!: () => void;
    let release!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const untilRelease = new Promise<void>(resolve => { release = resolve; });
    const forwardDate = addDays(today, 3);
    const editing = w.db.transaction(async tx => {
      await tx.update(vendorItems).set({ validFrom: forwardDate }).where(eq(vendorItems.id, mapping.id));
      locked();
      await untilRelease;
    });
    await ready;
    const requesting = Promise.resolve(approve(po.id));
    let settled = false;
    void requesting.then(() => { settled = true; });
    try {
      const deadline = Date.now() + 2000;
      let waiting = false;
      while (Date.now() < deadline && !settled) {
        const result = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock') as waiting`);
        if (result.rows[0]!.waiting) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting, 'Issue waits for the supplier rate edit').toBe(true);
    } finally { release(); await editing; }
    const failure = read(await requesting, 422);
    expect(failure).toMatchObject({ code: 'VENDOR_RATE_NOT_EFFECTIVE' });
    expect(failure.message).toContain(forwardDate);
    await unchanged(po.id);
    const [persisted] = await w.db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, po.id), eq(purchaseOrders.status, 'verified')));
    expect(persisted!.issuedAt).toBeNull();
  });
});
