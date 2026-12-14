import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { parties } from '../db/schema/masters.js';
import { stockMovements, vendorItems } from '../db/schema/procurement.js';
import { billWorld, call, upload, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let sequence = 0;
const date = todayIst();
const ok = (r: Awaited<ReturnType<typeof call>>, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (user: Signed, method: 'POST' | 'GET' | 'PATCH', path: string, body?: object) =>
  call(w.app, user, method, '/api/' + path, body);
const get = async (path: string, by = w.accountant) => ok(await go(by, 'GET', path));
const create = async (): Promise<string> => ok(await go(w.accountant, 'POST', 'items', {
  name: 'Fictional bag ' + ++sequence, code: 'FICTIONAL-BAG-' + sequence, category: 'material', uom: 'bag', gstBps: 1800,
}), 201).id;
const edit = (id: string, patch: object) => go(w.manager, 'PATCH', 'items/' + id, patch);
const mapRate = async (itemId: string) => ok(await go(w.accountant, 'POST', 'vendor-items', {
  vendorId: w.vendorId, itemId, ratePaise: 10000, gstBps: 1800, preferredRank: 1, validFrom: date,
}), 201);

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
});
afterAll(async () => { await w?.ctx.close(); });

it('keeps a delivery, on-hand stock and movement history in the unit used by the order', async () => {
  const itemId = await create();
  await mapRate(itemId);
  let po = ok(await go(w.accountant, 'POST', 'purchase-orders', {
    vendorId: w.vendorId, projectId: w.projectId, poDate: date, lines: [{ itemId, qty: '10', ratePaise: 10000, gstBps: 1800 }],
  }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    po = ok(await go(actor, 'POST', 'purchase-orders/' + po.id + '/' + action, {}));
  }
  const grn = ok(await go(w.supervisor, 'POST', 'grns', {
    purchaseOrderId: po.id, grnDate: date, challanNo: 'FICT-100', lines: [{ poLineId: po.lines[0].id, receivedQty: '10' }],
  }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'grn', docId: grn.id }, { filename: 'fictional.jpg', content: SAMPLE.jpeg }), 201);
  ok(await go(w.supervisor, 'POST', 'grns/' + grn.id + '/submit', {}));
  const attempted = await edit(itemId, { uom: 'kg', name: 'Should not apply' });
  expect((await get('purchase-orders/' + po.id)).lines[0].unit).toBe('bag');
  expect((await get('stock/balances')).find((r: {itemId: string}) => r.itemId === itemId))
    .toMatchObject({ uom: 'bag', qty: '10.000', valuePaise: 100000 });
  expect(await get('stock/movements?itemId=' + itemId)).toMatchObject([{ uom: 'bag', qty: '10.000' }]);
  expect(ok(attempted, 409).code).toBe('ITEM_UNIT_IN_USE');
  const saved = await get('items/' + itemId);
  expect(saved.name).not.toBe('Should not apply');
  expect(saved.unitLocked).toBe(true);
  expect(await get('items/' + itemId, w.supervisor)).not.toHaveProperty('unitLocked');
});

it('protects a vendor rate and an indent before the first stock receipt', async () => {
  for (const source of ['rate', 'indent']) {
    const itemId = await create();
    if (source === 'rate') await mapRate(itemId);
    else ok(await go(w.supervisor, 'POST', 'indents', { projectId: w.projectId, requiredBy: date, lines: [{ itemId, qty: '7' }] }), 201);
    expect(ok(await edit(itemId, { uom: 'kg' }), 409).code).toBe('ITEM_UNIT_IN_USE');
    expect(ok(await edit(itemId, { name: 'Edited ' + source, uom: 'bag' }))).toMatchObject({ name: 'Edited ' + source, uom: 'bag' });
    expect(await get('items/' + itemId)).toMatchObject({ unitLocked: true });
  }
});

it('checks movement history even when the balance is zero and no purchase order exists', async () => {
  const itemId = await create();
  const line = { projectId: w.projectId, itemId, date, type: 'ADJUSTMENT' as const, unitCostPaise: 0, valuePaise: 0,
    sourceType: 'audit', createdBy: w.manager.id };
  await w.db.insert(stockMovements).values([{ ...line, qty: '2.000' }, { ...line, qty: '-2.000' }]);
  expect(ok(await edit(itemId, { uom: 'box' }), 409).code).toBe('ITEM_UNIT_IN_USE');
  expect((await get('stock/movements?itemId=' + itemId)).map((m: { uom: string }) => m.uom)).toEqual(['bag', 'bag']);
});

it('allows a correction while unused and rejects a change from a supervisor', async () => {
  const id = await create();
  expect(ok(await edit(id, { uom: 'box' })).uom).toBe('box');
  expect((await go(w.supervisor, 'PATCH', 'items/' + id, { uom: 'kg' })).statusCode).toBe(403);
  expect(await get('items/' + id)).toMatchObject({ uom: 'box', unitLocked: false });
});

it('observes a first rate committed while the unit edit is waiting on the item', async () => {
  const itemId = await create();
  let pending!: Promise<Awaited<ReturnType<typeof edit>>>;
  await w.db.transaction(async (tx) => {
    await tx.insert(vendorItems).values({ vendorId: w.vendorId, itemId, ratePaise: 1200, gstBps: 1800, validFrom: date });
    const held = (await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0]!.pid;
    pending = Promise.resolve(edit(itemId, { uom: 'kg' }));
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const waiters = await w.db.execute(sql`select 1 from pg_stat_activity where datname=current_database()
        and ${held}::integer=any(pg_blocking_pids(pid)) and wait_event_type='Lock'`);
      if (waiters.rows.length) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error('Unit edit did not reach the fixture lock');
  });
  expect(ok(await pending, 409).code).toBe('ITEM_UNIT_IN_USE');
  expect(await get('items/' + itemId)).toMatchObject({ uom: 'bag', unitLocked: true });
});
