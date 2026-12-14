import { userProjects } from '../db/schema/identity.js';
import pg from 'pg';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { dmsDocuments, dmsVersions } from '../db/schema/dms.js';
import { auditLog } from '../db/schema/documents.js';
import { call, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { DiskStorage } from '../files/storage.js';
let w: VoucherWorld;
const oldExpiry = '2027-03-31',
  newExpiry = '2030-03-31';
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
beforeAll(async () => {
  w = await voucherWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
afterEach(() => vi.restoreAllMocks());
function send(
  actor: Signed,
  path: string,
  fields: Record<string, string>,
  revision?: string,
  file = { filename: 'fictional-renewal.pdf', content: SAMPLE.pdf },
) {
  const body = multipart(fields, file);
  return w.app.inject({
    method: 'POST',
    url: path,
    headers: { authorization: 'Bearer ' + actor.token, ...body.headers, ...(revision === undefined ? {} : { 'if-match': JSON.stringify(revision) }) },
    payload: body.payload,
  });
}
async function document() {
  return ok(
    await send(w.accountant, '/api/dms/documents', {
      meta: JSON.stringify({ title: 'Fictional licence', category: 'company', expiryDate: oldExpiry, tags: ['original'] }),
    }),
    201,
  );
}
const get = (d: { id: string }, actor = w.manager) => call(w.app, actor, 'GET', '/api/dms/documents/' + d.id).then((r) => ok(r));
const patch = (d: { id: string }, body: unknown, revision?: string, actor = w.manager) =>
  w.app.inject({
    method: 'PATCH',
    url: '/api/dms/documents/' + d.id,
    headers: { authorization: 'Bearer ' + actor.token, ...(revision === undefined ? {} : { 'if-match': JSON.stringify(revision) }) },
    payload: body as Record<string, unknown>,
  });
const version = (d: { id: string }, fields: Record<string, string> = {}, revision?: string, actor = w.manager) =>
  send(actor, '/api/dms/documents/' + d.id + '/versions', fields, revision);
async function audits(id: string) {
  return w.db.select().from(auditLog).where(eq(auditLog.entityId, id));
}
async function versions(id: string) {
  return w.db.select().from(dmsVersions).where(eq(dmsVersions.documentId, id));
}
async function gate() {
  let entered!: () => void, resume!: () => void;
  const ready = new Promise<void>((r) => {
      entered = r;
    }),
    free = new Promise<void>((r) => {
      resume = r;
    });
  const held = w.db.transaction(async (tx) => {
    await tx.execute(sql`lock table audit_log in share mode`);
    entered();
    await free;
  });
  await ready;
  return async () => {
    resume();
    await held;
  };
}
async function waiting(n: number) {
  const end = Date.now() + 3500;
  while (Date.now() < end) {
    const q = await w.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`,
    );
    if (q.rows[0]!.n >= n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Document requests did not reach their fixture locks');
}
function pauseRead(fragment: string) {
  const original = pg.Client.prototype.query;
  let reached!: () => void,
    resume!: () => void,
    armed = true;
  const ready = new Promise<void>((r) => {
      reached = r;
    }),
    free = new Promise<void>((r) => {
      resume = r;
    });
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const q = args[0] as string | { text?: string };
    const text = typeof q === 'string' ? q : (q?.text ?? '');
    if (armed && text.startsWith('select') && text.includes(fragment)) {
      armed = false;
      reached();
      return free.then(() => Reflect.apply(original, this, args));
    }
    return Reflect.apply(original, this, args);
  } as typeof pg.Client.prototype.query);
  return {
    ready,
    release: () => {
      resume();
      spy.mockRestore();
    },
  };
}

it('keeps one metadata edit when two conditional PATCH requests race', async () => {
  const d = await document(),
    release = await gate();
  const first = patch(d, { title: 'Winning licence', expiryDate: newExpiry }, d.updatedAt);
  let second: ReturnType<typeof patch> | undefined;
  try {
    await waiting(1);
    second = patch(d, { title: 'Older title', expiryDate: oldExpiry }, d.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  const saved = ok(await first);
  expect(ok(await second!, 409).code).toBe('DOCUMENT_CHANGED');
  expect(await get(d)).toMatchObject({ title: saved.title, expiryDate: newExpiry, updatedAt: saved.updatedAt });
  expect((await audits(d.id)).map((a) => a.action)).toEqual(['create', 'update']);
});
it('renews expiry and file in one winning version transaction with no stale orphan write', async () => {
  const d = await document(),
    put = vi.spyOn(DiskStorage.prototype, 'put'),
    release = await gate();
  const first = version(d, { expiryDate: newExpiry, note: 'Fictional renewed licence' }, d.updatedAt);
  let second: ReturnType<typeof version> | undefined;
  try {
    await waiting(1);
    second = version(d, { expiryDate: '2031-03-31' }, d.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  const saved = ok(await first, 201);
  expect(ok(await second!, 409).code).toBe('DOCUMENT_CHANGED');
  expect(put).toHaveBeenCalledTimes(1);
  expect(await get(d)).toMatchObject({ currentVersion: 2, expiryDate: newExpiry, fileId: saved.id });
  expect(await versions(d.id)).toHaveLength(2);
  const history = await audits(d.id);
  expect(history.map((a) => a.action)).toEqual(['create', 'new_version']);
  expect(history[1]!.after).toMatchObject({ expiryDate: newExpiry, note: 'Fictional renewed licence' });
});
it.each(['patch-first', 'version-first'] as const)('serializes metadata editing against renewal (%s)', async (order) => {
  const d = await document(),
    put = vi.spyOn(DiskStorage.prototype, 'put'),
    release = await gate();
  const first =
    order === 'patch-first' ? patch(d, { title: 'Latest title', expiryDate: newExpiry }, d.updatedAt) : version(d, { expiryDate: newExpiry }, d.updatedAt);
  let second: ReturnType<typeof patch> | ReturnType<typeof version> | undefined;
  try {
    await waiting(1);
    second =
      order === 'patch-first' ? version(d, { expiryDate: oldExpiry }, d.updatedAt) : patch(d, { title: 'Stale title', expiryDate: oldExpiry }, d.updatedAt);
    await waiting(2);
  } finally {
    await release();
  }
  ok(await first, order === 'patch-first' ? 200 : 201);
  expect(ok(await second!, 409).code).toBe('DOCUMENT_CHANGED');
  expect(await get(d)).toMatchObject({
    expiryDate: newExpiry,
    currentVersion: order === 'patch-first' ? 1 : 2,
    title: order === 'patch-first' ? 'Latest title' : d.title,
  });
  expect(put).toHaveBeenCalledTimes(order === 'patch-first' ? 0 : 1);
});
it.each(['archive', 'access'] as const)('rechecks %s after reading a file and before writing storage', async (change) => {
  const d = await document(),
    put = vi.spyOn(DiskStorage.prototype, 'put'),
    pause = pauseRead('from "dms_documents" where "dms_documents"."id" = $1 for update');
  const uploading = version(d, { expiryDate: newExpiry }, d.updatedAt);
  try {
    await pause.ready;
    ok(await patch(d, change === 'archive' ? { archived: true } : { allowedRoles: ['accountant'] }, undefined, w.owner));
  } finally {
    pause.release();
  }
  const result = await uploading;
  expect(ok(result, change === 'archive' ? 409 : 404).code).toBe(change === 'archive' ? 'ARCHIVED' : 'DOCUMENT_NOT_FOUND');
  expect(put).not.toHaveBeenCalled();
  expect(await versions(d.id)).toHaveLength(1);
  expect((await get(d, w.owner)).expiryDate).toBe(oldExpiry);
});
it.each(['', 'null', '2030-02-30', '03/31/2030', '2030-3-31'])('rejects explicitly invalid renewal expiry %s before storage', async (expiryDate) => {
  const d = await document(),
    put = vi.spyOn(DiskStorage.prototype, 'put');
  expect(ok(await version(d, { expiryDate }, d.updatedAt), 400).code).toBe('VALIDATION');
  expect(put).not.toHaveBeenCalled();
  expect(await get(d)).toMatchObject({ currentVersion: 1, expiryDate: oldExpiry, updatedAt: d.updatedAt });
  expect(await versions(d.id)).toHaveLength(1);
});
it('retains legacy headerless updates and existing expiry when the multipart date is omitted', async () => {
  const d = await document();
  ok(await patch(d, { tags: ['legacy'] }));
  ok(await version(d, { note: 'Legacy next file' }), 201);
  expect(await get(d)).toMatchObject({ currentVersion: 2, expiryDate: oldExpiry, tags: ['legacy'] });
});
it('advances metadata and version revisions even when the saved clock is ahead', async () => {
  const d = await document(),
    future = new Date(Date.now() + 60000);
  await w.db.update(dmsDocuments).set({ updatedAt: future }).where(eq(dmsDocuments.id, d.id));
  const saved = ok(await patch(d, { title: 'Clock corrected' }, future.toISOString()));
  expect(Date.parse(saved.updatedAt)).toBeGreaterThan(future.getTime());
  ok(await version(d, { expiryDate: newExpiry }, saved.updatedAt), 201);
  expect(Date.parse((await get(d)).updatedAt)).toBeGreaterThan(Date.parse(saved.updatedAt));
});
it('returns one no-store detail snapshot while a renewed file commits', async () => {
  const d = await document(),
    before = await get(d),
    pause = pauseRead('from "dms_versions" inner join "users"');
  const reading = call(w.app, w.manager, 'GET', '/api/dms/documents/' + d.id);
  try {
    await pause.ready;
    ok(await version(d, { expiryDate: newExpiry }, d.updatedAt), 201);
  } finally {
    pause.release();
  }
  const result = await reading;
  expect(result.headers['cache-control']).toBe('no-store');
  expect(ok(result)).toMatchObject({
    currentVersion: before.currentVersion,
    fileId: before.fileId,
    expiryDate: before.expiryDate,
    updatedAt: before.updatedAt,
    versions: before.versions,
  });
  expect((await get(d)).versions).toHaveLength(2);
});
it.each(['PATCH', 'version'] as const)('rejects malformed %s If-Match before changing a document', async (kind) => {
  const d = await document();
  const body = multipart({}, { filename: 'fictional.pdf', content: SAMPLE.pdf });
  const response = await w.app.inject({
    method: kind === 'PATCH' ? 'PATCH' : 'POST',
    url: '/api/dms/documents/' + d.id + (kind === 'version' ? '/versions' : ''),
    headers: { authorization: 'Bearer ' + w.manager.token, 'if-match': 'unquoted-revision', ...(kind === 'version' ? body.headers : {}) },
    payload: kind === 'PATCH' ? { title: 'Invalid header' } : body.payload,
  });
  expect(ok(response, 400).code).toBe('VALIDATION');
  expect(await get(d)).toMatchObject({ currentVersion: 1, title: d.title, updatedAt: d.updatedAt });
});

it.each(['edit', 'version'] as const)('checks a supervisor’s current assignment before committing a pending %s', async (action) => {
  const d = ok(
    await send(w.supervisor, '/api/dms/documents', {
      meta: JSON.stringify({ title: 'Site access', category: 'project', projectId: w.projectId }),
    }),
    201,
  );
  const put = vi.spyOn(DiskStorage.prototype, 'put');
  const pause = pauseRead('from "dms_documents" where "dms_documents"."id" = $1 for update');
  const pending =
    action === 'version'
      ? version(d, { expiryDate: newExpiry }, d.updatedAt, w.supervisor)
      : patch(d, { title: 'Site access edited' }, d.updatedAt, w.supervisor);
  try {
    await pause.ready;
    await w.db.delete(userProjects).where(eq(userProjects.userId, w.supervisor.id));
  } finally {
    pause.release();
  }
  try {
    expect(ok(await pending, 404).code).toBe('DOCUMENT_NOT_FOUND');
    expect(put).not.toHaveBeenCalled();
    expect(await get(d, w.owner)).toMatchObject({ title: 'Site access', currentVersion: 1 });
  } finally {
    await w.db.insert(userProjects).values({ userId: w.supervisor.id, projectId: w.projectId });
  }
});
