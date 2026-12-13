import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { items } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld,
  seq = 0;
beforeAll(async () => {
  w = await billWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const create = () =>
  call(w.app, w.accountant, 'POST', '/api/items', {
    code: 'ITEM-REVIEW-' + ++seq,
    name: 'Fictional reviewed item',
    category: 'material',
    uom: 'bag',
    gstBps: 1800,
    reorderLevel: '10',
  }).then((r) => read(r, 201));
function patch(v: any, body: unknown, actor: Signed = w.accountant, operator = actor.id) {
  return w.app.inject({
    method: 'PATCH',
    url: '/api/items/' + v.id,
    payload: body as any,
    headers: {
      authorization: 'Bearer ' + actor.token,
      'if-match': JSON.stringify(v.editRevision ?? 'sha256-' + 'a'.repeat(64)),
      'x-expected-operator-id': operator,
    },
  });
}
const state = async (id: string) => ({
  item: await w.db.select().from(items).where(eq(items.id, id)),
  audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(auditLog.id),
});
it('preserves another editors corrected GST and inactive status against a stale edit', async () => {
  const old = await create();
  const fresh = read(await patch(old, { gstBps: 500, active: false }));
  const before = await state(old.id);
  expect(read(await patch(old, { gstBps: 1200 }), 409).code).toBe('ITEM_CHANGED');
  expect(await state(old.id)).toEqual(before);
  expect(read(await patch(fresh, { name: 'Fictional reviewed correction' }))).toMatchObject({ gstBps: 500, active: false });
});
it('returns a stable content revision on list and detail and changes it after a real master correction', async () => {
  const v = await create();
  expect(v.editRevision).toMatch(/^sha256-[a-f0-9]{64}$/);
  expect(read(await call(w.app, w.accountant, 'GET', '/api/items/' + v.id)).editRevision).toBe(v.editRevision);
  expect(read(await call(w.app, w.accountant, 'GET', '/api/items')).find((x: any) => x.id === v.id).editRevision).toBe(v.editRevision);
  const next = read(await patch(v, { name: 'Fictional renamed item' }));
  expect(next.editRevision).not.toBe(v.editRevision);
  const legacy = read(await call(w.app, w.accountant, 'PATCH', '/api/items/' + v.id, { hsnSac: '2523' }));
  expect(legacy.editRevision).not.toBe(next.editRevision);
});
it('refuses an old operator and a revision belonging to another item with no audit effects', async () => {
  const a = await create(),
    b = await create(),
    before = await state(a.id);
  expect(read(await patch(a, { name: 'No wrong actor' }, w.owner, w.accountant.id), 409).code).toBe('ITEM_OPERATOR_CHANGED');
  expect(read(await patch({ ...a, editRevision: b.editRevision }, { name: 'No wrong item' }), 409).code).toBe('ITEM_CHANGED');
  expect(await state(a.id)).toEqual(before);
});
it('refuses incomplete or malformed conditional headers without changing the item', async () => {
  const v = await create(),
    before = await state(v.id);
  for (const headers of [
    { 'if-match': JSON.stringify(v.editRevision ?? 'sha256-' + 'a'.repeat(64)) },
    { 'x-expected-operator-id': w.accountant.id },
    { 'if-match': 'bad', 'x-expected-operator-id': w.accountant.id },
  ]) {
    const reply = await w.app.inject({
      method: 'PATCH',
      url: '/api/items/' + v.id,
      payload: { name: 'No change' },
      headers: { authorization: 'Bearer ' + w.accountant.token, ...headers },
    });
    expect(reply.statusCode).toBe(400);
  }
  expect(await state(v.id)).toEqual(before);
});
it('lets only one simultaneous edit use the same reviewed item and records only that winner', async () => {
  const v = await create(),
    before = await state(v.id);
  const replies = await Promise.all([patch(v, { gstBps: 500 }), patch(v, { gstBps: 1200 })]);
  expect(replies.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(replies.find((r) => r.statusCode === 409)!.json().code).toBe('ITEM_CHANGED');
  expect((await state(v.id)).audit.length).toBe(before.audit.length + 1);
  expect((await state(v.id)).item[0]!.gstBps).toBe(replies.find((r) => r.statusCode === 200)!.json().gstBps);
});
it.each(['role', 'inactive'] as const)('checks current item editor after queued %s loss', async (change) => {
  const v = await create(),
    before = await state(v.id);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => {
      enter = r;
    }),
    held = new Promise<void>((r) => {
      release = r;
    });
  const holding = w.db.transaction(async (tx) => {
    await tx.select().from(users).where(eq(users.id, w.accountant.id)).for('update');
    enter();
    await held;
    await tx.update(users).set(change === 'role' ? { role: 'supervisor' } : { active: false }).where(eq(users.id, w.accountant.id));
  });
  await entered;
  const pending = patch(v, { gstBps: 500 });
  try {
    const until = Date.now() + 4000;
    let waited = false;
    while (Date.now() < until) {
      const r = await w.db.execute<{ waiting: boolean }>(
        sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query ilike '%from "users"%for share%') as waiting`,
      );
      if (r.rows[0]?.waiting) {
        waited = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(waited).toBe(true);
    release();
    await holding;
    expect(read(await pending, change === 'role' ? 403 : 401).code).toBe(change === 'role' ? 'FORBIDDEN' : 'UNAUTHENTICATED');
    expect(await state(v.id)).toEqual(before);
  } finally {
    release();
    await holding;
    await Promise.allSettled([pending]);
    await w.db.update(users).set({ role: 'accountant', active: true }).where(eq(users.id, w.accountant.id));
  }
});

it('does not hold an item while waiting for its operator authority, preserving the user-before-item reference order', async () => {
  const v = await create();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const changing = w.db.transaction(async tx => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, w.accountant.id)).for('update');
    enter(); await hold;
  });
  await entered;
  const pending = patch(v, { name: 'Fictional orderly master correction' });
  try {
    const deadline = Date.now() + 4000;
    let waiting = false;
    while (Date.now() < deadline) {
      const result = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity
        where datname=current_database() and wait_event_type='Lock' and query ilike '%from "users"%for share%') as waiting`);
      if (result.rows[0]?.waiting) { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(waiting).toBe(true);
    // An indent also holds user SHARE before it reads an item SHARE. A queued
    // master edit must not hold the item in the opposite order during revocation.
    let itemAvailable = true;
    try {
      await w.db.transaction(tx => tx.execute(sql`select id from items where id=${v.id} for share nowait`));
    } catch (error) {
      const cause = error as { code?: string; cause?: { code?: string } };
      if ((cause.code ?? cause.cause?.code) !== '55P03') throw error;
      itemAvailable = false;
    }
    expect(itemAvailable).toBe(true);
  } finally {
    release(); await changing;
    read(await pending);
  }
});

it('refuses a mismatched opening actor on new item creation without allocating a record or audit', async () => {
  const before = {
    items: await w.db.select().from(items).orderBy(items.id),
    audit: await w.db.select().from(auditLog).orderBy(auditLog.id),
  };
  const response = await w.app.inject({
    method: 'POST',
    url: '/api/items',
    headers: { authorization: 'Bearer ' + w.accountant.token, 'x-expected-operator-id': w.owner.id },
    payload: { code: 'ITEM-NO-WRONG-ACTOR', name: 'Fictional rejected new item', category: 'material', uom: 'bag', gstBps: 1800 },
  });
  expect(read(response, 409).code).toBe('ITEM_OPERATOR_CHANGED');
  expect({
    items: await w.db.select().from(items).orderBy(items.id),
    audit: await w.db.select().from(auditLog).orderBy(auditLog.id),
  }).toEqual(before);
});
