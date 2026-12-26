import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { DiskStorage } from '../files/storage.js';
import { sendExpiryAlerts } from './routes.js';
import { call, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;
let otherProject: string;
let puts: MockInstance<DiskStorage['put']>;
const base = '/api/dms/documents';
const date = (days: number) => new Date(Date.parse(todayIst() + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const originalFile = { filename: 'fictional-policy.pdf', content: SAMPLE.pdf };
const metadata = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ title: 'Fictional site policy', category: 'project', projectId: w.projectId,
  folder: 'Insurance', description: 'Fictional creation request fixture', tags: ['policy'], expiryDate: date(7), allowedRoles: [], ...over });
const ok = (r: Awaited<ReturnType<typeof call>>, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const replay = (r: Awaited<ReturnType<typeof call>>) => { expect([200, 201], r.body).toContain(r.statusCode); return r.json(); };
beforeEach(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'DMS-OTHER', name: 'Fictional other site', type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23' }).returning();
  otherProject = p!.id;
  puts = vi.spyOn(DiskStorage.prototype, 'put');
});
afterEach(async () => { vi.restoreAllMocks(); await w?.ctx.close(); });

function send(actor: Signed, path: string, fields: Record<string, string>, file = originalFile, headers: Record<string, string> = {}) {
  const body = multipart(fields, file);
  return w.app.inject({ method: 'POST', url: path, headers: { authorization: 'Bearer ' + actor.token, ...body.headers, ...headers }, payload: body.payload });
}
const create = (requestId: string | undefined, meta = metadata(), file = originalFile, actor = w.accountant, expectedOperatorId: string | undefined = actor.id) =>
  send(actor, base, { meta: JSON.stringify(meta), ...(requestId ? { requestId } : {}), ...(expectedOperatorId ? { expectedOperatorId } : {}) }, file);
const lookup = (id: string, actor = w.accountant, expectedOperatorId: string | undefined = actor.id) => call(w.app, actor, 'GET',
  base + '/requests/' + id + (expectedOperatorId ? '?expectedOperatorId=' + expectedOperatorId : ''));
const detail = async (id: string, actor = w.accountant) => ok(await call(w.app, actor, 'GET', base + '/' + id));
async function counts() {
  return (await w.db.execute<{ documents: number; versions: number; creates: number }>(sql`select
    (select count(*)::int from dms_documents) as documents,
    (select count(*)::int from dms_versions) as versions,
    (select count(*)::int from audit_log where entity='dms_documents' and action='create') as creates`)).rows[0]!;
}

it('recovers an unknown document ID after the first upload committed but its response was lost', async () => {
  const requestId = randomUUID(), meta = metadata();
  // Do not obtain the document ID from this response, as an interrupted client could not.
  expect((await create(requestId, meta)).statusCode).toBe(201);
  const saved = await lookup(requestId);
  const recovered = ok(saved);
  const [persisted] = await w.db.select().from(dmsDocuments);
  expect(recovered).toMatchObject({ id: persisted!.id, createdBy: w.accountant.id });
  expect(recovered.requestId).toBe(requestId);
  expect(saved.headers['cache-control']).toBe('no-store');
  for (const field of ['requestFingerprint', 'requestSha256', 'storageKey', 'request_fingerprint', 'request_sha256', 'storage_key']) expect(recovered).not.toHaveProperty(field);
  expect(replay(await create(requestId.toUpperCase(), meta)).id).toBe(recovered.id);
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it('canonicalizes metadata sets, trimmed values, UUID case and the clean filename for an exact replay', async () => {
  const requestId = randomUUID(), meta = metadata({ title: '  Fictional site policy  ', tags: ['policy', 'insurance', 'policy'], allowedRoles: ['manager', 'accountant'] });
  const first = ok(await create(requestId, meta, { ...originalFile, filename: '../' + originalFile.filename }), 201);
  const again = replay(await create(requestId.toUpperCase(), { ...meta, title: 'Fictional site policy', projectId: w.projectId.toUpperCase(), tags: ['insurance', 'policy'], allowedRoles: ['accountant', 'manager'] }));
  expect(again).toMatchObject({ id: first.id, createdBy: w.accountant.id, requestId });
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it('checks the expected operator before accepting a first document upload', async () => {
  const r = await create(randomUUID(), metadata(), originalFile, w.manager, w.accountant.id);
  expect(ok(r, 409).code).toBe('DOCUMENT_OPERATOR_CHANGED');
  expect(await counts()).toEqual({ documents: 0, versions: 0, creates: 0 });
  expect(puts).not.toHaveBeenCalled();
});

it('replays an identical initial upload instead of creating a second document, file or create audit', async () => {
  const requestId = randomUUID(), meta = metadata();
  const first = ok(await create(requestId, meta), 201);
  const again = replay(await create(requestId, meta));
  expect(again).toMatchObject({ id: first.id, createdBy: w.accountant.id });
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it('serializes concurrent identical operator requests into one document identity and storage write', async () => {
  const requestId = randomUUID(), meta = metadata();
  const results = await Promise.all(Array.from({ length: 6 }, () => create(requestId, meta)));
  expect(results.every((r) => [200, 201].includes(r.statusCode))).toBe(true);
  expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it.each(['title', 'expiry', 'access', 'file bytes', 'unsupported bytes', 'filename'] as const)('refuses a changed %s for a consumed request key without another file or document', async (change) => {
  const requestId = randomUUID(), meta = metadata(), first = ok(await create(requestId, meta), 201);
  const changedMeta = change === 'title' ? { ...meta, title: 'Different fictional policy' } : change === 'expiry' ? { ...meta, expiryDate: date(90) }
    : change === 'access' ? { ...meta, allowedRoles: ['owner', 'manager'] } : meta;
  const file = change === 'unsupported bytes' ? { ...originalFile, content: SAMPLE.exe } : change === 'file bytes' ? { ...originalFile, content: Buffer.concat([SAMPLE.pdf, Buffer.from('\n% Different fictional policy\n')]) }
    : change === 'filename' ? { ...originalFile, filename: 'different-fictional-policy.pdf' } : originalFile;
  expect(ok(await create(requestId, changedMeta, file), 409).code).toBe('DOCUMENT_REQUEST_CHANGED');
  expect(ok(await lookup(requestId)).id).toBe(first.id);
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it('makes exactly one changed concurrent request win and rejects the other without orphan storage writes', async () => {
  const requestId = randomUUID();
  const responses = await Promise.all([create(requestId, metadata({ title: 'Fictional policy A' })), create(requestId, metadata({ title: 'Fictional policy B' }))]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect(responses.find((r) => r.statusCode === 409)!.json().code).toBe('DOCUMENT_REQUEST_CHANGED');
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it('allows intentional identical file and title uploads under different request keys', async () => {
  const meta = metadata();
  const a = ok(await create(randomUUID(), meta), 201), b = ok(await create(randomUUID(), meta), 201);
  expect(a.id).not.toBe(b.id);
  expect(await counts()).toEqual({ documents: 2, versions: 2, creates: 2 });
  expect(puts).toHaveBeenCalledTimes(2);
});

it('recovers the same identity after later metadata editing and renewal without overwriting either', async () => {
  const requestId = randomUUID(), meta = metadata(), first = ok(await create(requestId, meta), 201);
  const edited = await w.app.inject({ method: 'PATCH', url: base + '/' + first.id,
    headers: { authorization: 'Bearer ' + w.accountant.token, 'if-match': JSON.stringify(first.updatedAt) }, payload: { title: 'Fictional renewed policy register' } });
  const latest = ok(edited);
  ok(await send(w.accountant, base + '/' + first.id + '/versions', { note: 'Fictional renewal', expiryDate: date(90) },
    { filename: 'fictional-renewal.png', content: SAMPLE.png }, { 'if-match': JSON.stringify(latest.updatedAt) }), 201);
  expect(replay(await create(requestId, meta)).id).toBe(first.id);
  expect(ok(await lookup(requestId)).id).toBe(first.id);
  const now = await detail(first.id);
  expect(now).toMatchObject({ title: 'Fictional renewed policy register', currentVersion: 2, expiryDate: date(90) });
  expect(now.versions.map((v: { filename: string }) => v.filename)).toEqual(['fictional-renewal.png', originalFile.filename]);
  expect(await counts()).toEqual({ documents: 1, versions: 2, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(2);
});

it('cannot expose or duplicate the original request after current document visibility excludes its uploader', async () => {
  const requestId = randomUUID(), meta = metadata(), first = ok(await create(requestId, meta), 201);
  ok(await call(w.app, w.owner, 'PATCH', base + '/' + first.id, { allowedRoles: ['manager'], title: 'Private fictional renewed title' }));
  const hidden = await lookup(requestId), missing = await lookup(randomUUID());
  expect(hidden.statusCode).toBe(404); expect(missing.statusCode).toBe(404);
  expect(hidden.json()).toEqual(missing.json());
  expect(hidden.body).not.toContain(first.id); expect(hidden.body).not.toContain('Private fictional renewed title');
  expect((await create(requestId, meta)).statusCode).toBe(404);
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it('keeps the request actor scoped and rejects a different expected operator before revealing a match', async () => {
  const requestId = randomUUID(), meta = metadata(), first = ok(await create(requestId, meta), 201);
  const other = await lookup(requestId, w.manager), missing = await lookup(randomUUID(), w.manager);
  expect(other.statusCode).toBe(404); expect(other.json()).toEqual(missing.json());
  expect(ok(await create(requestId, meta, originalFile, w.manager, w.accountant.id), 409).code).toBe('DOCUMENT_OPERATOR_CHANGED');
  expect(ok(await lookup(requestId, w.manager, w.accountant.id), 409).code).toBe('DOCUMENT_OPERATOR_CHANGED');
  expect(ok(await lookup(randomUUID(), w.manager, w.accountant.id), 409).code).toBe('DOCUMENT_OPERATOR_CHANGED');
  const independent = ok(await create(requestId, meta, originalFile, w.manager), 201);
  expect(independent.id).not.toBe(first.id);
  expect(ok(await lookup(requestId, w.manager))).toMatchObject({ id: independent.id, createdBy: w.manager.id });
  expect(await counts()).toEqual({ documents: 2, versions: 2, creates: 2 });
});

it('does not disclose or replay a site upload once its supervisor has been reassigned', async () => {
  const requestId = randomUUID(), meta = metadata();
  ok(await create(requestId, meta, originalFile, w.supervisor), 201);
  ok(await w.app.inject({ method: 'PUT', url: '/api/users/' + w.supervisor.id + '/projects', headers: { authorization: 'Bearer ' + w.owner.token }, payload: { projectIds: [otherProject] } }));
  const hidden = await lookup(requestId, w.supervisor), missing = await lookup(randomUUID(), w.supervisor);
  expect(hidden.statusCode).toBe(404); expect(hidden.json()).toEqual(missing.json());
  expect([403, 404]).toContain((await create(requestId, meta, originalFile, w.supervisor)).statusCode);
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it('validates request UUIDs and requires authentication while retaining legacy uploads', async () => {
  const requestId = randomUUID();
  expect((await w.app.inject({ method: 'GET', url: base + '/requests/' + requestId })).statusCode).toBe(401);
  expect(ok(await create('invalid'), 400).code).toBe('VALIDATION');
  expect(ok(await create(requestId, metadata(), originalFile, w.accountant, 'invalid'), 400).code).toBe('VALIDATION');
  expect((await lookup('invalid')).statusCode).toBe(400);
  expect((await lookup(requestId, w.accountant, 'invalid')).statusCode).toBe(400);
  const fields = { meta: JSON.stringify(metadata()) };
  const a = ok(await send(w.accountant, base, fields), 201);
  const b = ok(await send(w.accountant, base, fields), 201);
  expect(a.id).not.toBe(b.id);
});

async function gate() {
  let ready!: () => void, free!: () => void;
  const locked = new Promise<void>((r) => { ready = r; }), release = new Promise<void>((r) => { free = r; });
  const holding = w.db.transaction(async (tx) => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await release; });
  await locked;
  return async () => { free(); await holding; };
}
async function waiting(count: number) {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const r = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (r.rows[0]!.n >= count) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error('Requests did not reach the synthetic document lock gate');
}
it('makes exact request lookup wait for an in-flight first document upload', async () => {
  const requestId = randomUUID(), release = await gate();
  const writing = create(requestId);
  let reading: ReturnType<typeof lookup> | undefined;
  try { await waiting(1); reading = lookup(requestId); await waiting(2); } finally { await release(); }
  const first = ok(await writing, 201);
  expect(ok(await reading!)).toMatchObject({ id: first.id, createdBy: w.accountant.id });
  expect(await counts()).toEqual({ documents: 1, versions: 1, creates: 1 });
  expect(puts).toHaveBeenCalledTimes(1);
});

it('does not duplicate expiry reminders when the original creation request is recovered', async () => {
  const requestId = randomUUID(), meta = metadata(), first = ok(await create(requestId, meta), 201);
  expect(await sendExpiryAlerts(w.db)).toBeGreaterThan(0);
  const before = (await w.db.execute(sql`select id from notifications where kind='document_expiry' and entity_id=${first.id} order by id`)).rows;
  expect(replay(await create(requestId, meta)).id).toBe(first.id);
  expect(await sendExpiryAlerts(w.db)).toBe(0);
  expect((await w.db.execute(sql`select id from notifications where kind='document_expiry' and entity_id=${first.id} order by id`)).rows).toEqual(before);
});

it('keeps the request fingerprint private and does not expose another operator’s nonce through ordinary reads or edits', async () => {
  const requestId = randomUUID(), first = ok(await create(requestId), 201);
  expect(first.requestId).toBe(requestId); expect(first).not.toHaveProperty('requestFingerprint');
  const list = ok(await call(w.app, w.manager, 'GET', base));
  const shown = await detail(first.id, w.manager);
  const edited = ok(await call(w.app, w.manager, 'PATCH', base + '/' + first.id, { title: 'Fictional reviewed title' }));
  for (const row of [list.find((r: { id: string }) => r.id === first.id), shown, edited]) {
    expect(row).not.toHaveProperty('requestId'); expect(row).not.toHaveProperty('requestFingerprint');
  }
  const audits = await w.db.execute(sql`select before,after from audit_log where entity='dms_documents' and entity_id=${first.id}`);
  expect(JSON.stringify(audits.rows)).not.toContain('requestFingerprint');
  expect(JSON.stringify(audits.rows)).not.toContain('requestId');
});
