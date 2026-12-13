import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { fyOf, WORK_ORDER_PREFIX } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { numberSeries } from '../db/schema/accounting.js';
import { workOrderItems, workOrderMilestones, workOrders } from '../db/schema/contracts.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld,
  card: { id: string; items: Array<{ id: string }> },
  sequence = 0;
const date = todayIst(),
  future = '2035-01-01T00:00:00.000Z';
type Order = {
  id: string;
  updatedAt: string;
  status: string;
  workStatus: string;
  docNo: string | null;
  issuedAt: string | null;
  title: string;
  valuePaise: number;
  items: Array<{ id: string; rateItemId: string; qty: string; ratePaise: number; description: string }>;
  milestones: Array<{ id: string; name: string; status: string }>;
};
const read = (response: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(response.statusCode, response.body).toBe(status);
  return response.json() as any;
};
const headers = (actor: Signed, order: Order) => ({ 'if-match': JSON.stringify(order.updatedAt), 'x-expected-operator-id': actor.id });
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, extra: Record<string, string> = {}) =>
  w.app.inject({
    method,
    url: path,
    headers: { authorization: 'Bearer ' + actor.token, ...extra },
    ...(body === undefined ? {} : { payload: body as object }),
  });
const step = (actor: Signed, order: Order, action: string, guarded = true, comment?: string) =>
  go(actor, 'POST', `/api/work-orders/${order.id}/${action}`, comment ? { comment } : {}, guarded ? headers(actor, order) : {});
const get = (id: string) => go(w.accountant, 'GET', '/api/work-orders/' + id).then((r) => read(r) as Order);
beforeAll(async () => {
  w = await billWorld();
  read(
    await call(w.app, w.manager, 'PUT', `/api/contractors/${w.contractorId}/profile`, {
      model: 'sqft_rate',
      defaultRetentionBps: 0,
      tdsSection: null,
    }),
  );
  card = read(
    await go(w.accountant, 'POST', '/api/rate-cards', {
      contractorId: w.contractorId,
      title: 'Fictional guarded WO rates',
      validFrom: date,
      items: [{ description: 'Fictional scoped work', uom: 'sqft', measureType: 'direct', ratePaise: 10000, gstBps: 0 }],
    }),
    201,
  );
}, 60000);
afterAll(async () => {
  await w?.ctx.close();
});
const input = () => ({
  contractorId: w.contractorId,
  projectId: w.projectId,
  rateCardId: card.id,
  contractModel: 'sqft_rate',
  title: 'Fictional revision order ' + ++sequence,
  woDate: date,
  retentionBps: 0,
  items: [{ rateItemId: card.items[0]!.id, qty: '100' }],
  milestones: [{ name: 'Fictional completion', shareBps: 10000 }],
});
const draft = async () => read(await go(w.accountant, 'POST', '/api/work-orders', input()), 201) as Order;
async function verified() {
  let order = await draft();
  order = read(await step(w.accountant, order, 'submit'));
  return read(await step(w.manager, order, 'verify')) as Order;
}
async function issued() {
  const order = await verified();
  return read(await step(w.owner, order, 'approve')) as Order;
}
async function snapshot(id: string) {
  return {
    header: await w.db.select().from(workOrders).where(eq(workOrders.id, id)),
    items: await w.db.select().from(workOrderItems).where(eq(workOrderItems.workOrderId, id)),
    milestones: await w.db.select().from(workOrderMilestones).where(eq(workOrderMilestones.workOrderId, id)),
    actions: await w.db.select().from(approvalActions).where(eq(approvalActions.docId, id)),
    audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)),
    series: await w.db
      .select()
      .from(numberSeries)
      .where(and(eq(numberSeries.prefix, WORK_ORDER_PREFIX), eq(numberSeries.fy, fyOf(date)))),
  };
}
it('keeps a newer scope quantity when a stale full draft save changes only its old title', async () => {
  const original = await draft();
  const saved = read(
    await go(
      w.accountant,
      'PATCH',
      '/api/work-orders/' + original.id,
      { items: [{ rateItemId: card.items[0]!.id, qty: '120' }] },
      headers(w.accountant, original),
    ),
  ) as Order;
  const before = await snapshot(original.id);
  const refused = await go(
    w.accountant,
    'PATCH',
    '/api/work-orders/' + original.id,
    {
      title: 'Fictional stale title',
      items: [{ rateItemId: card.items[0]!.id, qty: '100' }],
      milestones: [{ name: 'Fictional completion', shareBps: 10000 }],
    },
    headers(w.accountant, original),
  );
  expect(read(refused, 409).code).toBe('WO_CHANGED');
  expect(await snapshot(original.id)).toEqual(before);
  expect(await get(original.id)).toMatchObject({ updatedAt: saved.updatedAt, items: [{ qty: '120.000' }] });
});
it('refuses old approval after rejection, scope editing and verification return to the same status without issuing or auditing', async () => {
  const old = await verified();
  let current = read(await step(w.owner, old, 'reject', true, 'Fictional scope correction')) as Order;
  current = read(
    await go(
      w.accountant,
      'PATCH',
      '/api/work-orders/' + old.id,
      { items: [{ rateItemId: card.items[0]!.id, qty: '200' }], terms: 'Fictional replacement payment terms' },
      headers(w.accountant, current),
    ),
  );
  current = read(await step(w.accountant, current, 'submit'));
  current = read(await step(w.manager, current, 'verify'));
  expect(current.status).toBe(old.status);
  const before = await snapshot(old.id);
  expect(read(await step(w.owner, old, 'approve'), 409).code).toBe('WO_CHANGED');
  expect(await snapshot(old.id)).toEqual(before);
  expect(await get(old.id)).toMatchObject({ status: 'verified', docNo: null, issuedAt: null, items: [{ qty: '200.000' }] });
  const accepted = read(await step(w.owner, current, 'approve')) as Order;
  expect(accepted).toMatchObject({ status: 'posted', valuePaise: 2000000 });
  expect(Date.parse(accepted.updatedAt)).toBeGreaterThan(Date.parse(current.updatedAt));
});
it('allows exactly one guarded concurrent edit from the same revision', async () => {
  const original = await draft(),
    before = await snapshot(original.id);
  const replies = await Promise.all(
    ['120', '130'].map((qty) =>
      go(
        w.accountant,
        'PATCH',
        '/api/work-orders/' + original.id,
        { items: [{ rateItemId: card.items[0]!.id, qty }] },
        headers(w.accountant, original),
      ),
    ),
  );
  expect(replies.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(read(replies.find((r) => r.statusCode === 409)!, 409).code).toBe('WO_CHANGED');
  const accepted = read(replies.find((r) => r.statusCode === 200)!);
  expect((await get(original.id)).items[0]!.qty).toBe(accepted.items[0].qty);
  expect((await snapshot(original.id)).audit).toHaveLength(before.audit.length + 1);
});
it('allows one guarded issuance and rejects its duplicate without another number or workflow audit', async () => {
  const order = await verified(),
    before = await snapshot(order.id);
  const replies = await Promise.all([step(w.owner, order, 'approve'), step(w.owner, order, 'approve')]);
  expect(replies.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(read(replies.find((r) => r.statusCode === 409)!, 409).code).toBe('WO_CHANGED');
  const after = await snapshot(order.id);
  expect(after.actions).toHaveLength(before.actions.length + 1);
  expect(after.audit).toHaveLength(before.audit.length + 1);
  expect(after.series[0]!.next).toBe((before.series[0]?.next ?? 1) + 1);
});
it('refuses a different operator on draft edit and approval without any document side effects', async () => {
  for (const scenario of ['edit', 'approve'] as const) {
    const order = scenario === 'edit' ? await draft() : await verified(),
      actor = scenario === 'edit' ? w.accountant : w.owner,
      before = await snapshot(order.id);
    const response = await go(
      actor,
      scenario === 'edit' ? 'PATCH' : 'POST',
      '/api/work-orders/' + order.id + (scenario === 'edit' ? '' : '/approve'),
      scenario === 'edit' ? { title: 'Fictional wrong-operator title' } : {},
      { ...headers(actor, order), 'x-expected-operator-id': w.manager.id },
    );
    expect(read(response, 409).code).toBe('WO_OPERATOR_CHANGED');
    expect(await snapshot(order.id)).toEqual(before);
  }
});
it('advances revisions monotonically even after a newer stored timestamp and draft submission recalculation', async () => {
  let order = await draft();
  await w.db
    .update(workOrders)
    .set({ updatedAt: new Date(future) })
    .where(eq(workOrders.id, order.id));
  order = await get(order.id);
  const edited = read(
    await go(w.accountant, 'PATCH', '/api/work-orders/' + order.id, { title: 'Fictional monotonic edit' }, headers(w.accountant, order)),
  ) as Order;
  expect(Date.parse(edited.updatedAt)).toBeGreaterThan(Date.parse(future));
  const submitted = read(await step(w.accountant, edited, 'submit')) as Order;
  expect(Date.parse(submitted.updatedAt)).toBeGreaterThan(Date.parse(edited.updatedAt));
  const checked = read(await step(w.manager, submitted, 'verify')) as Order;
  expect(Date.parse(checked.updatedAt)).toBeGreaterThan(Date.parse(submitted.updatedAt));
});
it('invalidates an old close or milestone action after a milestone changes while the issued status stays the same', async () => {
  const order = await issued(),
    path = `/api/work-orders/${order.id}/milestones/${order.milestones[0]!.id}/achieve`;
  const achieved = read(
    await go(w.manager, 'POST', path, { achievedOn: date, note: 'Fictional verified completion' }, headers(w.manager, order)),
  ) as Order;
  expect(Date.parse(achieved.updatedAt)).toBeGreaterThan(Date.parse(order.updatedAt));
  const before = await snapshot(order.id);
  expect(
    read(
      await go(
        w.manager,
        'POST',
        '/api/work-orders/' + order.id + '/close',
        { reason: 'Fictional stale close' },
        headers(w.manager, order),
      ),
      409,
    ).code,
  ).toBe('WO_CHANGED');
  expect(await snapshot(order.id)).toEqual(before);
  expect(read(await go(w.manager, 'POST', path, { achievedOn: date }, headers(w.manager, order)), 409).code).toBe('WO_CHANGED');
  expect(await snapshot(order.id)).toEqual(before);
  const closed = read(
    await go(
      w.manager,
      'POST',
      '/api/work-orders/' + order.id + '/close',
      { reason: 'Fictional order finished' },
      headers(w.manager, achieved),
    ),
  ) as Order;
  expect(closed.workStatus).toBe('closed');
  expect(Date.parse(closed.updatedAt)).toBeGreaterThan(Date.parse(achieved.updatedAt));
});
it.each([
  { 'if-match': 'unquoted-revision' },
  { 'if-match': '*' },
  { 'if-match': 'W/"2026-12-13T00:00:00.000Z"' },
  { 'if-match': '"not-an-iso-time"', 'x-expected-operator-id': 'not-a-uuid' },
] as Array<Record<string, string>>)('rejects malformed revision headers without changing a draft', async (extra) => {
  const order = await draft(),
    before = await snapshot(order.id);
  read(await go(w.accountant, 'PATCH', '/api/work-orders/' + order.id, { title: 'Fictional rejected header' }, extra), 400);
  expect(await snapshot(order.id)).toEqual(before);
});
it('rejects a partially guarded existing-document request rather than silently dropping either guard', async () => {
  const order = await draft(),
    before = await snapshot(order.id);
  const partial: Record<string, string>[] = [{ 'if-match': JSON.stringify(order.updatedAt) }, { 'x-expected-operator-id': w.accountant.id }];
  for (const extra of partial)
    read(await go(w.accountant, 'PATCH', '/api/work-orders/' + order.id, { title: 'Fictional partial guard' }, extra), 400);
  expect(await snapshot(order.id)).toEqual(before);
});
it('pins an initial creator without pretending a new document has an earlier revision', async () => {
  const count = () => w.db.select({ id: workOrders.id }).from(workOrders);
  const before = await count();
  expect(read(await go(w.accountant, 'POST', '/api/work-orders', input(), { 'x-expected-operator-id': w.owner.id }), 409).code).toBe(
    'WO_OPERATOR_CHANGED',
  );
  expect(await count()).toEqual(before);
  read(
    await go(w.accountant, 'POST', '/api/work-orders', input(), {
      'if-match': JSON.stringify(future),
      'x-expected-operator-id': w.accountant.id,
    }),
    400,
  );
  expect(await count()).toEqual(before);
  const created = read(await go(w.accountant, 'POST', '/api/work-orders', input(), { 'x-expected-operator-id': w.accountant.id }), 201);
  expect(created.createdBy).toBe(w.accountant.id);
});
it('retains legacy unguarded edit and workflow compatibility', async () => {
  let order = await draft();
  order = read(await go(w.accountant, 'PATCH', '/api/work-orders/' + order.id, { title: 'Fictional legacy correction' }));
  for (const [actor, action] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
  ] as const)
    order = read(await step(actor, order, action, false));
  expect(order.status).toBe('posted');
});
async function waitForWoLock() {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const waiting = await w.db.execute<{ waiting: boolean }>(
      sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query ilike '%work_orders%') as waiting`,
    );
    if (waiting.rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('Guarded write did not wait for the work-order lock');
}
it('rechecks a queued approver after role loss instead of using its earlier authenticated role', async () => {
  const order = await verified(),
    before = await snapshot(order.id);
  let release!: () => void, entered!: () => void;
  const locked = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  const holding = w.db.transaction(async (tx) => {
    await tx.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.id, order.id)).for('update');
    entered();
    await gate;
  });
  await locked;
  let response: ReturnType<typeof step> | undefined;
  try {
    response = step(w.owner, order, 'approve');
    await waitForWoLock();
    await w.db.update(users).set({ role: 'accountant' }).where(eq(users.id, w.owner.id));
    release();
    await holding;
    read(await response, 403);
    expect(await snapshot(order.id)).toEqual(before);
  } finally {
    release();
    await holding;
    await response?.catch(() => {});
    await w.db.update(users).set({ role: 'owner' }).where(eq(users.id, w.owner.id));
  }
});
it('returns no-store work-order detail for current printing and review', async () => {
  const order = await draft(),
    response = await go(w.accountant, 'GET', '/api/work-orders/' + order.id);
  read(response);
  expect(response.headers['cache-control']).toBe('no-store');
});
