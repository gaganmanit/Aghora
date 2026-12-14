import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { userProjects, users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { indents, indentLines } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld, itemId: string, secondItemId: string;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: unknown) => call(w.app, actor, method, url, body);
const payload = (extra: Record<string, unknown> = {}) => ({ projectId: w.projectId, requiredBy: todayIst(), note: 'Fictional original wanted work', lines: [{ itemId, qty: '5', note: 'Fictional sealed bags' }], ...extra });
const create = (requestId: string, body = payload(), actor = w.supervisor, expectedOperatorId = actor.id) => go(actor, 'POST', '/api/indents', { ...body, requestId, expectedOperatorId });
const lookup = (requestId: string, actor = w.supervisor, expectedOperatorId = actor.id) => go(actor, 'GET', `/api/indents/requests/${requestId}?expectedOperatorId=${expectedOperatorId}`);
const read = (id: string, actor = w.supervisor) => go(actor, 'GET', '/api/indents/' + id).then(r => ok(r));
const patch = (saved: { id: string; updatedAt: string }, values: object, actor = w.supervisor) => w.app.inject({ method: 'PATCH', url: '/api/indents/' + saved.id, headers: { authorization: 'Bearer ' + actor.token, 'if-match': JSON.stringify(saved.updatedAt) }, payload: values });
const step = (saved: { id: string; updatedAt: string }, action: string, actor = action === 'approve' ? w.owner : w.supervisor) => w.app.inject({ method: 'POST', url: `/api/indents/${saved.id}/${action}`, headers: { authorization: 'Bearer ' + actor.token, ...(action === 'submit' ? { 'if-match': JSON.stringify(saved.updatedAt) } : {}) }, payload: {} });
const count = async () => (await w.db.execute<{ n: number }>(sql`select count(*)::int as n from indents`)).rows[0]!.n;
const snapshot = async (id: string) => ({ header: await w.db.select().from(indents).where(eq(indents.id, id)), lines: await w.db.select().from(indentLines).where(eq(indentLines.indentId, id)), audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)) });
beforeAll(async () => {
  w = await billWorld();
  for (const [code, name] of [['IND-REQUEST-1', 'Fictional recovery cement'], ['IND-REQUEST-2', 'Fictional recovery sand']]) {
    const created = ok(await go(w.accountant, 'POST', '/api/items', { code, name, category: 'material', uom: 'bag', gstBps: 1800 }), 201);
    if (itemId) secondItemId = created.id; else itemId = created.id;
  }
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

it('binds a new request to the initiating operator before creating anything', async () => {
  const before = await count();
  expect(ok(await create(randomUUID(), payload(), w.manager, w.supervisor.id), 409).code).toBe('INDENT_OPERATOR_CHANGED');
  expect(await count()).toBe(before);
});

it('finds a committed creation after its response is lost and replays one identity without another write', async () => {
  const key = randomUUID(), body = payload();
  // The caller deliberately does not consume the successful first response body.
  expect((await create(key, body)).statusCode).toBe(201);
  const recovered = ok(await lookup(key));
  expect(recovered).toMatchObject({ createdBy: w.supervisor.id, requestId: key, projectId: body.projectId, status: 'draft' });
  const before = await snapshot(recovered.id), total = await count();
  const replay = ok(await create(key, body), 201);
  expect(replay).toMatchObject({ id: recovered.id, createdBy: w.supervisor.id, requestId: key, replayed: true });
  expect(await count()).toBe(total);
  expect(await snapshot(recovered.id)).toEqual(before);
  for (const field of ['requestFingerprint', 'request_fingerprint', 'originalPayload', 'wantedProjectId']) expect(replay).not.toHaveProperty(field);
  expect(await read(recovered.id)).not.toHaveProperty('requestId');
});

it('canonicalizes decimal quantities, trimmed notes and UUID case while preserving exact original intent', async () => {
  const key = randomUUID();
  const first = ok(await create(key, payload({ note: '  Fictional original wanted work  ', lines: [{ itemId, qty: '0005.000', note: '  Fictional sealed bags  ' }] })), 201);
  expect(first).not.toHaveProperty('replayed');
  expect(first.requestId).toBe(key);
  const replay = ok(await create(key.toUpperCase(), payload({ projectId: w.projectId.toUpperCase(), lines: [{ itemId: itemId.toUpperCase(), qty: '5.0', note: 'Fictional sealed bags' }] }), w.supervisor, w.supervisor.id.toUpperCase()), 201);
  expect(replay).toMatchObject({ id: first.id, requestId: key, replayed: true });
});

it.each(['project', 'date', 'item', 'quantity', 'line note', 'note'])('rejects changed original %s instead of silently reusing or creating', async changed => {
  const key = randomUUID(), original = payload();
  const first = ok(await create(key, original), 201), before = await snapshot(first.id), total = await count();
  const body = changed === 'project' ? payload({ projectId: w.otherProjectId })
    : changed === 'date' ? payload({ requiredBy: '2027-01-20' })
      : changed === 'item' ? payload({ lines: [{ itemId: secondItemId, qty: '5', note: 'Fictional sealed bags' }] })
        : changed === 'quantity' ? payload({ lines: [{ itemId, qty: '6', note: 'Fictional sealed bags' }] })
          : changed === 'line note' ? payload({ lines: [{ itemId, qty: '5', note: 'Fictional other line instruction' }] }) : payload({ note: 'Fictional other instruction' });
  const actor = changed === 'project' ? w.manager : w.supervisor;
  // The project case uses its own creator with authority over both projects.
  if (changed === 'project') {
    const managerKey = randomUUID(), managerFirst = ok(await create(managerKey, original, actor), 201), managerBefore = await snapshot(managerFirst.id);
    expect(ok(await create(managerKey, body, actor), 409).code).toBe('INDENT_REQUEST_CHANGED');
    expect(await snapshot(managerFirst.id)).toEqual(managerBefore);
  } else {
    expect(ok(await create(key, body), 409).code).toBe('INDENT_REQUEST_CHANGED');
    expect(await count()).toBe(total);
  }
  expect(await snapshot(first.id)).toEqual(before);
});

it.each(['edited', 'submitted', 'posted', 'cancelled'])('returns the current %s copy without overwriting it from the original request', async state => {
  const key = randomUUID(), body = payload();
  let saved = ok(await create(key, body), 201);
  saved = ok(await patch(saved, { note: 'Fictional later edit', lines: [{ itemId, qty: '12', note: 'Fictional reviewed amount' }] }));
  if (state === 'submitted' || state === 'posted') saved = ok(await step(saved, 'submit'));
  if (state === 'posted') saved = ok(await step(saved, 'approve'));
  if (state === 'cancelled') saved = ok(await step(saved, 'discard'));
  const before = await snapshot(saved.id);
  const recovered = ok(await lookup(key)), replay = ok(await create(key, body), 201);
  for (const current of [recovered, replay]) expect(current).toMatchObject({ id: saved.id, status: saved.status, note: 'Fictional later edit', updatedAt: saved.updatedAt, lines: [{ qty: '12.000', note: 'Fictional reviewed amount' }] });
  expect(replay.replayed).toBe(true);
  expect(await snapshot(saved.id)).toEqual(before);
});

it('scopes keys by creator and hides unknown requests without leaking original payload', async () => {
  const key = randomUUID(), first = ok(await create(key), 201);
  expect(ok(await lookup(key, w.manager), 404).code).toBe('INDENT_REQUEST_NOT_FOUND');
  expect(ok(await lookup(randomUUID()), 404).code).toBe('INDENT_REQUEST_NOT_FOUND');
  expect(ok(await lookup(key, w.manager, w.supervisor.id), 409).code).toBe('INDENT_OPERATOR_CHANGED');
  const separate = ok(await create(key, payload(), w.manager), 201);
  expect(separate.id).not.toBe(first.id);
  expect(ok(await lookup(key, w.manager))).toMatchObject({ id: separate.id, createdBy: w.manager.id });
});

it('uses current project visibility after an edit without exposing its earlier site', async () => {
  const key = randomUUID(), body = payload();
  const [site] = await w.db.insert(projects).values({ code: 'IND-REQUEST-B', name: 'Fictional request destination', type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23' }).returning({ id: projects.id });
  const assign = (projectIds: string[]) => go(w.owner, 'PUT', `/api/users/${w.supervisor.id}/projects`, { projectIds }).then(r => ok(r));
  try {
    await assign([w.projectId, site!.id]);
    const first = ok(await create(key, body), 201);
    ok(await patch(first, { projectId: site!.id, note: 'Fictional current site note' }));
    await assign([site!.id]);
    const recovered = ok(await lookup(key));
    expect(recovered).toMatchObject({ id: first.id, projectId: site!.id, note: 'Fictional current site note' });
    expect(JSON.stringify(recovered)).not.toContain(w.projectId);
    expect((await create(key, body)).statusCode).toBe(403);
    await assign([w.projectId]);
    expect(ok(await lookup(key), 404).code).toBe('INDENT_REQUEST_NOT_FOUND');
    expect(ok(await create(key, body), 404).code).toBe('INDENT_REQUEST_NOT_FOUND');
  } finally { await assign([w.projectId]); }
});

it('serializes concurrent identical requests into one indent and one create audit', async () => {
  const key = randomUUID(), body = payload(), before = await count();
  const responses = await Promise.all(Array.from({ length: 4 }, () => create(key, body)));
  const copies = responses.map(r => ok(r, 201));
  expect(new Set(copies.map(c => c.id)).size).toBe(1);
  expect(copies.filter(c => c.replayed === true)).toHaveLength(3);
  expect(await count()).toBe(before + 1);
  expect((await snapshot(copies[0].id)).audit).toHaveLength(1);
});

it.each(['create', 'lookup', 'replay'])('rechecks assignment after a queued %s obtains its request lock', async operation => {
  const key = randomUUID(), body = payload(), first = operation === 'create' ? undefined : ok(await create(key, body), 201);
  const before = first ? await snapshot(first.id) : undefined, total = await count();
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(resolve => { entered = resolve; });
  const free = new Promise<void>(resolve => { release = resolve; });
  const gate = w.db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('indent_create_request'), hashtext(${w.supervisor.id.toLowerCase() + ':' + key}))`);
    entered(); await free;
  });
  await held;
  const waiting = Promise.resolve(operation === 'lookup' ? lookup(key) : create(key, body));
  try {
    const deadline = Date.now() + 2500;
    let blocked = false;
    while (Date.now() < deadline) {
      const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock') as waiting`);
      if (state.rows[0]!.waiting) { blocked = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(blocked).toBe(true);
    await w.db.transaction(async tx => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, w.supervisor.id)).for('update');
      await tx.delete(userProjects).where(eq(userProjects.userId, w.supervisor.id));
    });
  } finally { release(); await gate; }
  try {
    expect(ok(await waiting, operation === 'create' ? 403 : 404).code).toBe(operation === 'create' ? 'PROJECT_FORBIDDEN' : 'INDENT_REQUEST_NOT_FOUND');
    if (first) expect(await snapshot(first.id)).toEqual(before);
    expect(await count()).toBe(total);
  } finally { ok(await go(w.owner, 'PUT', `/api/users/${w.supervisor.id}/projects`, { projectIds: [w.projectId] })); }
});

it('keeps legacy creation and strict PATCH protections while requiring paired request metadata', async () => {
  const legacy = ok(await go(w.supervisor, 'POST', '/api/indents', payload()), 201);
  expect(legacy).not.toHaveProperty('requestId');
  expect((await go(w.supervisor, 'POST', '/api/indents', { ...payload(), requestId: randomUUID() })).statusCode).toBe(400);
  expect((await go(w.supervisor, 'POST', '/api/indents', { ...payload(), expectedOperatorId: w.supervisor.id })).statusCode).toBe(400);
  expect((await patch(legacy, { requestId: randomUUID(), expectedOperatorId: w.supervisor.id })).statusCode).toBe(400);
  expect((await go(w.supervisor, 'GET', '/api/indents/requests/' + randomUUID())).statusCode).toBe(400);
  expect((await lookup('not-a-uuid')).statusCode).toBe(400);
  expect((await create('not-a-uuid')).statusCode).toBe(400);
});
