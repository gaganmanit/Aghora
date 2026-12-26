import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { auditLog } from '../db/schema/documents.js';
import { attachments } from '../db/schema/files.js';
import { users } from '../db/schema/identity.js';
import { call, SAMPLE, upload, voucherWorld, type VoucherWorld, type Signed } from '../test/fixtures.js';
import { todayIst } from '../approvals/workflow.js';
import { DiskStorage } from './storage.js';

let w: VoucherWorld;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 201) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
beforeAll(async () => { w = await voucherWorld(); }, 60_000);
afterAll(async () => { await w?.ctx.close(); });
afterEach(() => vi.restoreAllMocks());
async function document() {
  return ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', { type: 'payment', date: todayIst(), narration: 'Fictional keyed upload', lines: [{ accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 1000 }, { accountId: w.A['1110'], creditPaise: 1000 }] }));
}
function send(docId: string, requestId?: string, options: { actor?: Signed; filename?: string; content?: Buffer; docType?: string } = {}) {
  return upload(w.app, options.actor ?? w.accountant, { docType: options.docType ?? 'voucher', docId, ...(requestId === undefined ? {} : { requestId }) }, { filename: options.filename ?? 'fictional.jpg', content: options.content ?? SAMPLE.jpeg, contentType: 'image/jpeg' });
}
async function rows(docId: string) { return w.db.select().from(attachments).where(eq(attachments.docId, docId)); }
async function uploadsFor(ids: string[]) {
  const found = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'attachments'), eq(auditLog.action, 'upload')));
  return found.filter(a => ids.includes(a.entityId!));
}
async function auditGate() {
  let ready!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => { ready = resolve; }); const free = new Promise<void>(resolve => { resume = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await free; });
  await entered; return async () => { resume(); await holding; };
}
async function waitLocks(n: number) {
  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    const r = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (r.rows[0]!.n >= n) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Upload requests did not reach the expected fixture locks');
}
function pauseBeforeDocumentLock() {
  const original = pg.Client.prototype.query;
  let reached!: () => void, resume!: () => void;
  const ready = new Promise<void>(resolve => { reached = resolve; }); const free = new Promise<void>(resolve => { resume = resolve; }); let armed = true;
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const q = args[0] as string | { text?: string }; const text = typeof q === 'string' ? q : q?.text ?? '';
    if (armed && text.startsWith('select') && text.includes('from "vouchers"') && text.includes('for update')) { armed = false; reached(); return free.then(() => Reflect.apply(original, this, args)); }
    return Reflect.apply(original, this, args);
  } as typeof pg.Client.prototype.query);
  return { ready, release: () => { resume(); spy.mockRestore(); } };
}

it('replays one exact keyed upload with one stored file, row and audit, hiding request metadata', async () => {
  const d = await document(), key = randomUUID(); const put = vi.spyOn(DiskStorage.prototype, 'put');
  const first = ok(await send(d.id, key)); const second = ok(await send(d.id, key), 200);
  expect(second).toEqual(first); expect(put).toHaveBeenCalledTimes(1); expect(await rows(d.id)).toHaveLength(1);
  const audit = await uploadsFor([first.id]); expect(audit).toHaveLength(1);
  for (const hidden of ['requestId', 'requestSha256', 'request_id', 'request_sha256']) { expect(first).not.toHaveProperty(hidden); expect(audit[0]!.after).not.toHaveProperty(hidden); }
  const detail = ok(await call(w.app, w.accountant, 'GET', '/api/vouchers/' + d.id), 200);
  expect(detail.attachments[0]).not.toHaveProperty('requestId'); expect(detail.attachments[0]).not.toHaveProperty('requestSha256');
  const record = await w.db.execute<{ request_id: string; request_sha256: string }>(sql`select request_id,request_sha256 from attachments where id=${first.id}`);
  expect(record.rows[0]!.request_id).toBe(key); expect(record.rows[0]!.request_sha256).toMatch(/^[a-f0-9]{64}$/);
});
it.each(['bytes', 'unsupported bytes', 'filename'] as const)('refuses a changed %s under the same request key without another storage write', async changed => {
  const d = await document(), key = randomUUID(); const put = vi.spyOn(DiskStorage.prototype, 'put'); const first = ok(await send(d.id, key));
  const retry = await send(d.id, key, changed === 'bytes' ? { content: Buffer.concat([SAMPLE.jpeg, Buffer.from('other')]) } : changed === 'unsupported bytes' ? { content: SAMPLE.exe } : { filename: 'changed.jpg' });
  expect(ok(retry, 409).code).toBe('UPLOAD_REQUEST_CHANGED'); expect(put).toHaveBeenCalledTimes(1); expect(await rows(d.id)).toHaveLength(1); expect(await uploadsFor([first.id])).toHaveLength(1);
});
it('compares the cleaned filename and detected bytes rather than an incoming path', async () => {
  const d = await document(), key = randomUUID(); const first = ok(await send(d.id, key, { filename: 'folder/fictional.jpg' }));
  expect(ok(await send(d.id, key), 200).id).toBe(first.id);
});
it('serializes simultaneous exact requests through the existing document lock', async () => {
  const d = await document(), key = randomUUID(); const put = vi.spyOn(DiskStorage.prototype, 'put'); const release = await auditGate();
  const first = send(d.id, key); let second: ReturnType<typeof send> | undefined;
  try { await waitLocks(1); second = send(d.id, key); await waitLocks(2); } finally { await release(); }
  const a = ok(await first), b = ok(await second!, 200); expect(b.id).toBe(a.id); expect(put).toHaveBeenCalledTimes(1); expect(await rows(d.id)).toHaveLength(1); expect(await uploadsFor([a.id])).toHaveLength(1);
});
it('returns the committed retry to an original request that reaches the document lock late', async () => {
  const d = await document(), key = randomUUID(); const put = vi.spyOn(DiskStorage.prototype, 'put'); const pause = pauseBeforeDocumentLock(); const original = send(d.id, key);
  let retry: any;
  try { await pause.ready; retry = ok(await send(d.id, key)); } finally { pause.release(); }
  expect(ok(await original, 200).id).toBe(retry.id); expect(put).toHaveBeenCalledTimes(1); expect(await rows(d.id)).toHaveLength(1); expect(await uploadsFor([retry.id])).toHaveLength(1);
});
it('keeps unkeyed legacy uploads distinct and usable', async () => {
  const d = await document(); const first = ok(await send(d.id)), second = ok(await send(d.id));
  expect(second.id).not.toBe(first.id); expect(await rows(d.id)).toHaveLength(2);
  expect((await call(w.app, w.manager, 'GET', '/api/files/' + first.id)).rawPayload.equals(SAMPLE.jpeg)).toBe(true);
});
it('scopes the same request UUID independently by document and uploader', async () => {
  const a = await document(), b = await document(), key = randomUUID();
  const first = ok(await send(a.id, key)), otherDoc = ok(await send(b.id, key)), otherActor = ok(await send(a.id, key, { actor: w.owner }));
  expect(new Set([first.id, otherDoc.id, otherActor.id]).size).toBe(3);
  expect(ok(await send(a.id, key, { actor: w.owner }), 200).id).toBe(otherActor.id);
});
it('requires current access and draft status before replaying even an exact key', async () => {
  const d = await document(), key = randomUUID(); ok(await send(d.id, key));
  expect(ok(await send(d.id, key, { actor: w.manager }), 403).code).toBe('FORBIDDEN');
  ok(await call(w.app, w.accountant, 'POST', '/api/vouchers/' + d.id + '/submit', {}), 200);
  expect(ok(await send(d.id, key), 409).code).toBe('NOT_EDITABLE');
  expect(await rows(d.id)).toHaveLength(1);
});
it('rejects malformed request UUIDs without creating a file', async () => {
  const d = await document(); expect(ok(await send(d.id, 'not-a-uuid'), 400).code).toBe('VALIDATION'); expect(await rows(d.id)).toHaveLength(0);
});

it('replays keyed DPR photos without advancing the report revision or exposing key metadata', async () => {
  const d = ok(await call(w.app, w.owner, 'POST', '/api/dpr', { projectId: w.projectId, reportDate: todayIst(), weather: 'clear', work: [{ activity: 'Fictional finishing work', qty: '1', uom: 'sqm' }] }));
  const key = randomUUID(), put = vi.spyOn(DiskStorage.prototype, 'put');
  const first = ok(await send(d.id, key, { actor: w.owner, docType: 'dpr' }));
  expect(ok(await send(d.id, key, { actor: w.owner, docType: 'dpr' }), 200).id).toBe(first.id);
  const detail = ok(await call(w.app, w.owner, 'GET', '/api/dpr/' + d.id), 200);
  expect(detail.updatedAt).toBe(d.updatedAt); expect(detail.attachments).toHaveLength(1);
  expect(detail.attachments[0]).not.toHaveProperty('requestId'); expect(detail.attachments[0]).not.toHaveProperty('requestSha256');
  expect(put).toHaveBeenCalledTimes(1);
});

function receipt(docId: string, requestId: string, actor = w.accountant, expected = actor.id) {
  return call(w.app, actor, 'GET', '/api/files/requests/' + requestId + '?docType=voucher&docId=' + docId + '&expectedOperatorId=' + expected);
}

it('checks a committed attachment by document, uploader and request without exposing the digest', async () => {
  const d = await document(), other = await document(), key = randomUUID();
  expect(ok(await receipt(d.id, key), 200)).toEqual({ attachment: null });
  const saved = ok(await send(d.id, key));
  expect(ok(await receipt(d.id, key), 200)).toEqual({ attachment: saved });
  expect(ok(await receipt(d.id, key, w.owner), 200)).toEqual({ attachment: null });
  expect(ok(await receipt(other.id, key), 200)).toEqual({ attachment: null });
  expect((await receipt(d.id, key, w.supervisor)).statusCode).toBeOneOf([403, 404]);
  expect(await uploadsFor([saved.id])).toHaveLength(1);
});

it('a switched account cannot upload or look up the first operator’s attachment', async () => {
  const d = await document(), key = randomUUID();
  const input = { docType: 'voucher', docId: d.id, requestId: key, expectedOperatorId: w.accountant.id };
  const write = await upload(w.app, w.owner, input, { filename: 'evidence.jpg', content: SAMPLE.jpeg });
  expect(ok(write, 409).code).toBe('UPLOAD_OPERATOR_CHANGED');
  expect(ok(await receipt(d.id, key, w.owner, w.accountant.id), 409).code).toBe('UPLOAD_OPERATOR_CHANGED');
  expect(await rows(d.id)).toHaveLength(0);
});

it('waits for an in-flight upload to commit before reporting the request result', async () => {
  const d = await document(), key = randomUUID(), resume = await auditGate();
  const first = send(d.id, key);
  let check: ReturnType<typeof receipt> | undefined;
  try {
    await waitLocks(1);
    check = receipt(d.id, key);
    await waitLocks(2);
  } finally { await resume(); }
  const saved = ok(await first);
  expect(ok(await check!, 200)).toEqual({ attachment: saved });
});

it('rechecks a revoked uploader after waiting for the document lock', async () => {
  const d = await document(), key = randomUUID(), gate = pauseBeforeDocumentLock();
  const attempted = send(d.id, key);
  try {
    await gate.ready;
    await w.db.update(users).set({ active: false }).where(eq(users.id, w.accountant.id));
    gate.release();
    const response = await attempted;
    expect(response.statusCode).toBe(403);
    expect(await rows(d.id)).toHaveLength(0);
  } finally {
    gate.release();
    await w.db.update(users).set({ active: true }).where(eq(users.id, w.accountant.id));
  }
});

it('requires current permission to add attendance or repair proof even for a former site supervisor’s own records', async () => {
  const actor = await w.newUser('9800000040', 'supervisor', [w.projectId]);
  const day = ok(await call(w.app, actor, 'POST', '/api/projects/' + w.projectId + '/attendance/' + todayIst() + '/day', {}), 200).day;
  const snag = ok(await call(w.app, actor, 'POST', '/api/snags', {
    projectId: w.projectId, unit: 'Test unit', location: 'Test wall', description: 'Fictional loose tile',
    category: 'tiling', severity: 'minor', assigneeType: 'user', assigneeUserId: actor.id,
  }));
  const created = ok(await call(w.app, actor, 'POST', '/api/snags/' + snag.id + '/fixes', { note: 'Fictional repair' }));
  const id = created.fixes[0].id;
  await w.db.update(users).set({ role: 'accountant' }).where(eq(users.id, actor.id));
  const dayReply = await send(day.id, randomUUID(), { actor, docType: 'attendance_day' });
  const repairReply = await send(id, randomUUID(), { actor, docType: 'rectification' });
  expect([dayReply.statusCode, repairReply.statusCode]).toEqual([403, 403]);
  expect(await rows(day.id)).toHaveLength(0);
  expect(await rows(id)).toHaveLength(0);
});

it('takes the same user-then-day locks as the attendance writer for uploads and their receipts', async () => {
  const day = ok(await call(w.app, w.owner, 'POST', '/api/projects/' + w.projectId + '/attendance/' + todayIst() + '/day', {}), 200).day;
  const key = randomUUID();
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  const locks = () => spy.mock.calls.map(args => {
    const q = args[0] as string | { text?: string };
    return typeof q === 'string' ? q : q.text ?? '';
  }).flatMap(q => q.includes('from "users"') && q.includes('for share') ? ['user'] :
    q.includes('from "attendance_days"') && q.includes('for update') ? ['day'] : []);
  const saved = ok(await send(day.id, key, { actor: w.owner, docType: 'attendance_day' }));
  expect(locks()).toEqual(['user', 'day']);
  spy.mockClear();
  const path = '/api/files/requests/' + key + '?docType=attendance_day&docId=' + day.id + '&expectedOperatorId=' + w.owner.id;
  expect(ok(await call(w.app, w.owner, 'GET', path), 200)).toEqual({ attachment: saved });
  expect(locks()).toEqual(['user', 'day']);
});
