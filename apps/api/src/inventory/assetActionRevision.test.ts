import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { siteAssets } from '../db/schema/inventory.js';
import { users } from '../db/schema/identity.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, code = 200) => {
  expect(r.statusCode, r.body).toBe(code);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => call(w.app, actor, method, url, body);
const asset = async () =>
  read(
    await go(w.manager, 'POST', '/api/assets', {
      source: 'direct',
      name: 'Fictional reviewed tool',
      category: 'tool',
      qty: 2,
      costPaise: 100,
      acquiredOn: date,
      projectId: w.projectId,
      custodianType: 'user',
      custodianUserId: w.supervisor.id,
    }),
    201,
  );
const get = (id: string) => go(w.owner, 'GET', '/api/assets/' + id).then((r) => read(r));
const actionBody = (kind: string) =>
  kind === 'condition'
    ? { date, condition: 'under_repair', note: 'Fictional repair observation' }
    : { date, ...(kind === 'transfer' ? { toProjectId: w.otherProjectId } : {}), custodianType: 'user', custodianUserId: w.manager.id };
const action = (
  a: any,
  kind: string,
  body = actionBody(kind),
  actor = w.manager,
  headers: Record<string, string> = { 'if-match': JSON.stringify(a.updatedAt), 'x-expected-operator-id': actor.id },
) =>
  w.app.inject({
    method: 'POST',
    url: `/api/assets/${a.id}/${kind}`,
    headers: { authorization: 'Bearer ' + actor.token, ...headers },
    payload: body,
  });
const audits = async (id: string) => {
  const q = await w.db.execute<{ n: number }>(sql`select count(*)::int n from audit_log where entity='site_assets' and entity_id=${id}`);
  return q.rows[0]!.n;
};
beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});
it.each(['transfer', 'custody', 'condition'])('refuses a stale reviewed %s without changing asset or audit history', async (kind) => {
  const a = await asset();
  read(await go(w.manager, 'PATCH', '/api/assets/' + a.id, { notes: 'New saved instructions' }));
  const current = await get(a.id),
    count = await audits(a.id);
  expect(read(await action(a, kind), 409).code).toBe('ASSET_CHANGED');
  expect(await get(a.id)).toMatchObject({
    updatedAt: current.updatedAt,
    projectId: current.projectId,
    condition: current.condition,
    custodianUserId: current.custodianUserId,
    events: current.events,
  });
  expect(await audits(a.id)).toBe(count);
});
it('refuses an old source after a same-day away-and-back move', async () => {
  const a = await asset();
  read(await go(w.manager, 'POST', '/api/assets/' + a.id + '/transfer', actionBody('transfer')));
  read(await go(w.manager, 'POST', '/api/assets/' + a.id + '/transfer', { ...actionBody('transfer'), toProjectId: w.projectId }));
  expect(read(await action(a, 'condition'), 409).code).toBe('ASSET_CHANGED');
  expect((await get(a.id)).condition).toBe('active');
});
it('rejects an operator switch before changing holder', async () => {
  const a = await asset(),
    count = await audits(a.id);
  expect(
    read(
      await action(a, 'custody', undefined, w.owner, { 'if-match': JSON.stringify(a.updatedAt), 'x-expected-operator-id': w.manager.id }),
      409,
    ).code,
  ).toBe('ASSET_OPERATOR_CHANGED');
  expect(await audits(a.id)).toBe(count);
  expect((await get(a.id)).events).toHaveLength(1);
});
it.each([
  { 'if-match': '"2026-01-01T00:00:00.000Z"' },
  { 'x-expected-operator-id': '00000000-0000-4000-8000-000000000001' },
  { 'if-match': 'W/"2026-01-01T00:00:00.000Z"', 'x-expected-operator-id': '00000000-0000-4000-8000-000000000001' },
] as Array<Record<string, string>>)('rejects incomplete or malformed review headers', async (headers) => {
  const a = await asset();
  read(await action(a, 'condition', undefined, w.manager, headers), 400);
  expect((await get(a.id)).events).toHaveLength(1);
});
it('retains compatibility with a legacy unguarded action', async () => {
  const a = await asset();
  read(await go(w.manager, 'POST', '/api/assets/' + a.id + '/condition', actionBody('condition')));
  expect((await get(a.id)).condition).toBe('under_repair');
});
it('advances revisions even when the previous stamp is ahead of the clock', async () => {
  const a = await asset();
  await w.db
    .update(siteAssets)
    .set({ updatedAt: new Date('2099-01-01T00:00:00.000Z') })
    .where(eq(siteAssets.id, a.id));
  const opening = await get(a.id),
    saved = read(await action(opening, 'condition'));
  expect(Date.parse(saved.updatedAt)).toBeGreaterThan(Date.parse(opening.updatedAt));
  expect(read(await action(opening, 'custody'), 409).code).toBe('ASSET_CHANGED');
});
async function lockedAsset(id: string) {
  let ready!: () => void, release!: () => void;
  const acquired = new Promise<void>((r) => {
      ready = r;
    }),
    held = new Promise<void>((r) => {
      release = r;
    });
  const work = w.db.transaction(async (tx) => {
    await tx.select().from(siteAssets).where(eq(siteAssets.id, id)).for('update');
    ready();
    await held;
  });
  await acquired;
  return async () => {
    release();
    await work;
  };
}
async function waiting(count: number) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    const q = await w.db.execute<{ n: number }>(
      sql`select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`,
    );
    if (q.rows[0]!.n >= count) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Synthetic queued action did not reach asset lock');
}
it('allows only one of two concurrent actions reviewed against the same state', async () => {
  const a = await asset(),
    release = await lockedAsset(a.id),
    first = action(a, 'custody');
  let second: ReturnType<typeof action> | undefined;
  try {
    await waiting(1);
    second = action(a, 'condition');
    await waiting(2);
  } finally {
    await release();
  }
  const responses = await Promise.all([first, second!]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(read(responses.find((r) => r.statusCode === 409)!, 409).code).toBe('ASSET_CHANGED');
  expect((await get(a.id)).events).toHaveLength(2);
});
it('rechecks current permission after a guarded action waits on the asset lock', async () => {
  const a = await asset(),
    release = await lockedAsset(a.id),
    request = action(a, 'condition');
  try {
    await waiting(1);
    await w.db.update(users).set({ active: false }).where(eq(users.id, w.manager.id));
  } finally {
    await release();
  }
  try {
    read(await request, 403);
    expect((await get(a.id)).events).toHaveLength(1);
  } finally {
    await w.db.update(users).set({ active: true }).where(eq(users.id, w.manager.id));
  }
});
