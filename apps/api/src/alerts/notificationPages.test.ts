import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { users } from '../db/schema/identity.js';
import { notifications } from '../db/schema/alerts.js';
import { todayIst } from '../approvals/workflow.js';
import { billWorld, call, type Signed, type BillWorld } from '../test/fixtures.js';
import { writeIndent } from '../test/indent.js';
import { raiseEscalation } from './escalations.js';

let w: BillWorld;
const path = '/api/notifications';
const ok = (r: Awaited<ReturnType<typeof call>>, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
type Row = { id: string; createdAt: string; title: string };
type Page = { items: Row[]; hasMore: boolean; unreadCount: number; nextCursor: string | null };
const get = async (actor: Signed, q = ''): Promise<Page> => ok(await call(w.app, actor, 'GET', path + q));
const count = async (actor: Signed) => ok(await call(w.app, actor, 'GET', path + '/unread-count')).count;
const assign = async (projectIds: string[]) => ok(await call(w.app, w.owner, 'PUT', '/api/users/' + w.supervisor.id + '/projects', { projectIds }));
beforeAll(async () => { w = await billWorld(); });
afterAll(async () => { await w?.ctx.close(); });

it('can reach every row of a batch with equal timestamps exactly once across a new arrival and a read', async () => {
  const ids = (await w.db.insert(notifications).values(Array.from({ length: 65 }, (_, i) => ({
    userId: w.accountant.id, kind: 'approval_request', title: 'Example review ' + i,
    createdAt: new Date('2026-12-13T00:00:00.000Z'),
  }))).returning({ id: notifications.id })).map(r => r.id).sort().reverse();
  const initial = '?kind=approval_request&filter=unread&limit=30';
  const first = await get(w.accountant, initial);
  expect(first.hasMore).toBe(true);
  expect(first.items).toHaveLength(30);
  expect(first.nextCursor).toBeTruthy();
  expect(first.items.map(i => i.id)).toEqual(ids.slice(0, 30));
  ok(await call(w.app, w.accountant, 'POST', path + '/' + first.items[0]!.id + '/read', {}));
  await w.db.insert(notifications).values({ userId: w.accountant.id, kind: 'approval_request', title: 'Newer', createdAt: new Date('2026-12-14T00:00:00Z') });
  const second = await get(w.accountant, initial + '&cursor=' + encodeURIComponent(first.nextCursor!));
  expect(second.items.map(i => i.id)).toEqual(ids.slice(30, 60));
  const third = await get(w.accountant, initial + '&cursor=' + encodeURIComponent(second.nextCursor!));
  expect(third.items.map(i => i.id)).toEqual(ids.slice(60));
  expect(third).toMatchObject({ hasMore: false, nextCursor: null, unreadCount: 65 });
  expect((await get(w.accountant, initial)).items[0]?.title).toBe('Newer');
});

it('keeps the microseconds that JSON dates truncate and supports the older before filter', async () => {
  const inserted = await w.db.insert(notifications).values(['123100', '123500', '123999'].map((fraction) => ({
    userId: w.accountant.id, kind: 'bank', title: 'Transfer ' + fraction,
    createdAt: sql`cast(${'2026-12-13T00:00:00.' + fraction + 'Z'} as timestamptz)`,
  }))).returning({ id: notifications.id });
  const q = '?kind=bank&limit=1';
  const newest = await get(w.accountant, q);
  expect(newest.items[0]?.title).toBe('Transfer 123999');
  expect(newest.nextCursor).toBeTruthy();
  await w.db.delete(notifications).where(eq(notifications.id, newest.items[0]!.id));
  const middle = await get(w.accountant, q + '&cursor=' + encodeURIComponent(newest.nextCursor!));
  expect(middle.items[0]?.title).toBe('Transfer 123500');
  const first = await get(w.accountant, q + '&cursor=' + encodeURIComponent(middle.nextCursor!));
  expect(first.items[0]?.id).toBe(inserted[0]!.id);
  expect(first.hasMore).toBe(false);
  expect((await get(w.accountant, '?kind=bank&before=2026-12-13T00:00:00.124Z')).items).toHaveLength(2);
});

it('rejects invalid and ambiguous page boundaries instead of repeating page one', async () => {
  await w.db.insert(notifications).values(['First', 'Second'].map(title => ({ userId: w.manager.id, kind: 'gst', title })));
  const current = await get(w.manager, '?limit=1');
  for (const q of ['cursor=garbage', 'cursor=', 'cursor=' + encodeURIComponent(current.nextCursor!) + '&before=2026-12-13T00:00:00Z']) {
    ok(await call(w.app, w.accountant, 'GET', path + '?' + q), 400);
  }
});

it('hides a former site decision and escalation in list, count, individual and bulk read operations', async () => {
  const item = ok(await call(w.app, w.accountant, 'POST', '/api/items', {
    code: 'NOTE-SITE', name: 'Example aggregate', category: 'material', uom: 'kg', gstBps: 0,
  }), 201);
  const draft = ok(await call(w.app, w.supervisor, 'POST', '/api/indents', {
    projectId: w.projectId, requiredBy: todayIst(), lines: [{ itemId: item.id, qty: '3' }],
  }), 201);
  ok(await writeIndent(w, draft));
  ok(await call(w.app, w.manager, 'POST', '/api/indents/' + draft.id + '/reject', { comment: 'Example site-only correction' }));
  await raiseEscalation(w.db, { source: 'site_review', entityType: 'indent', entityId: draft.id,
    title: 'Example site escalation', projectId: w.projectId, roles: ['supervisor'], level: 1 });
  const visible = await get(w.supervisor);
  expect(visible.items).toHaveLength(2);
  const ids = visible.items.map(n => n.id);
  try {
    await assign([]);
    ok(await call(w.app, w.supervisor, 'GET', '/api/indents/' + draft.id), 403);
    expect((await get(w.supervisor)).items).toHaveLength(0);
    expect(await count(w.supervisor)).toBe(0);
    for (const id of ids) ok(await call(w.app, w.supervisor, 'POST', path + '/' + id + '/read', {}), 404);
    expect(ok(await call(w.app, w.supervisor, 'POST', path + '/read-all', {}))).toMatchObject({ marked: 0, unreadCount: 0 });
    const kept = await w.db.select().from(notifications).where(and(eq(notifications.userId, w.supervisor.id), inArray(notifications.id, ids)));
    expect(kept).toHaveLength(2);
    expect(kept.every(n => n.readAt === null)).toBe(true);
  } finally {
    await assign([w.projectId]);
  }
  expect(await count(w.supervisor)).toBe(2);
});

it('binds mark-all to the account that reviewed the notifications', async () => {
  await w.db.insert(notifications).values({ userId: w.accountant.id, kind: 'bank', title: 'Statement updated' });
  const before = await count(w.accountant);
  expect(before).toBeGreaterThan(0);
  const mark = (expectedOperatorId: string) => call(w.app, w.accountant, 'POST', path + '/read-all', { expectedOperatorId });
  expect(ok(await mark(w.manager.id), 409).code).toBe('NOTIFICATION_OPERATOR_CHANGED');
  expect(await count(w.accountant)).toBe(before);
  ok(await mark('not-an-operator'), 400);
  expect(ok(await mark(w.accountant.id))).toMatchObject({ marked: before, unreadCount: 0 });
});

it('hides GST hold details from a former accountant and preserves their delivery history', async () => {
  const actor = w.accountant;
  const [hold] = await w.db.insert(notifications).values({
    userId: actor.id, kind: 'gst', title: 'GST held on example invoice', entityType: 'gst_recon_item',
    body: 'Fictional supplier note', link: '/gst?period=2026-12',
  }).returning({ id: notifications.id });
  const q = '?kind=gst';
  expect((await get(actor, q)).items.map(i => i.id)).toEqual([hold!.id]);
  const changeRole = (role: 'accountant' | 'supervisor') => w.db.update(users).set({ role }).where(eq(users.id, actor.id));
  try {
    await changeRole('supervisor');
    ok(await call(w.app, actor, 'GET', '/api/gst/holds'), 403);
    expect((await get(actor, q)).items).toHaveLength(0);
    expect(await count(actor)).toBe(0);
    ok(await call(w.app, actor, 'POST', path + '/' + hold!.id + '/read', {}), 404);
    expect(ok(await call(w.app, actor, 'POST', path + '/read-all', {})).marked).toBe(0);
  } finally {
    await changeRole('accountant');
  }
  expect((await get(actor, q + '&filter=unread')).items.map(i => i.id)).toEqual([hold!.id]);
});

it('withdraws office financial escalations after moving a recipient to a site role', async () => {
  const actor = w.manager;
  for (const [source, entityType] of [['bank_unreconciled', 'bank_statement_line'], ['gst_mismatch', 'gst_recon_item']] as const) {
    await raiseEscalation(w.db, { source, entityType, entityId: w.vendorId, title: 'Fictional office ' + source,
      roles: ['manager'], level: 1 });
  }
  const q = '?kind=escalation&filter=unread';
  const prior = await get(actor, q);
  expect(prior.items).toHaveLength(2);
  try {
    await w.db.update(users).set({ role: 'supervisor' }).where(eq(users.id, actor.id));
    expect((await get(actor, q)).items).toHaveLength(0);
    for (const note of prior.items) ok(await call(w.app, actor, 'POST', path + '/' + note.id + '/read', {}), 404);
    ok(await call(w.app, actor, 'POST', path + '/read-all', {}));
  } finally {
    await w.db.update(users).set({ role: 'manager' }).where(eq(users.id, actor.id));
  }
  expect((await get(actor, q)).items.map(r => r.id)).toEqual(prior.items.map(r => r.id));
});
