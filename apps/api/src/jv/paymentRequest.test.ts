import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { jvTranchePayments } from '../db/schema/jv.js';
import { projects } from '../db/schema/masters.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;
let projectId: string;
const date = todayIst();
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: object) => call(w.app, actor, method, path, body);
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
beforeAll(async () => {
  w = await voucherWorld();
  projectId = (await w.db.insert(projects).values({ code: 'JV-REPLAY', name: 'Fictional payment recovery', siteAddress:'Fictional Bhopal', type: 'development', stateCode: '23' }).returning({ id: projects.id }))[0]!.id;
});
afterAll(async () => { await w?.ctx.close(); });
async function tranche() {
  const agreement = read(await go(w.manager, 'POST', '/api/jv', {
    name: 'Fictional replay parcel', village: 'Fictional village', district: 'Bhopal', khasraNos: 'TEST', areaSqft: '1000', shareModel: 'area', ownerShareBps: 4000,
    status: 'active', projectId, landowners: [{ name: 'Fictional landowner', shareBps: 10000 }],
    tranches: [{ name: 'Partial deposit', kind: 'deposit', amountPaise: 1_000_000, requires: [] }],
  }), 201);
  return { ...agreement.tranches[0], agreementId: agreement.id };
}
const body = (requestId?: string) => ({ date, cashBankAccountId: w.A['1110'], amountPaise: 100_000, ...(requestId ? { requestId } : {}) });
const pay = (id: string, request: object, actor = w.accountant) => go(actor, 'POST', '/api/jv/tranches/' + id + '/pay', request);
const payments = (id: string) => w.db.select().from(jvTranchePayments).where(eq(jvTranchePayments.trancheId, id));

it('returns one saved voucher when concurrent requests use the same payment key', async () => {
  const t = await tranche();
  const request = body(randomUUID());
  const responses = await Promise.all([pay(t.id, request), pay(t.id, request)]);
  expect(responses.map(r => r.statusCode).sort()).toEqual([200, 201]);
  const created = responses.find(r => r.statusCode === 201)!.json();
  expect(responses.find(r => r.statusCode === 200)!.json()).toEqual({ voucherId: created.voucherId, replayed: true });
  expect(await payments(t.id)).toHaveLength(1);
  const voucher = read(await go(w.accountant, 'GET', '/api/vouchers/' + created.voucherId));
  expect(voucher).toMatchObject({ status: 'draft', journalEntryId: null });
});

it.each(['amountPaise', 'cashBankAccountId', 'date', 'narration'] as const)('refuses a changed %s for an existing key', async field => {
  const t = await tranche();
  const request = body(randomUUID());
  read(await pay(t.id, request), 201);
  const changed = { ...request, [field]: field === 'amountPaise' ? 200_000 : field === 'cashBankAccountId' ? w.A['1160'] : field === 'date' ? '2026-01-01' : 'Another instruction' };
  const refused = read(await pay(t.id, changed), 409);
  expect(refused.code).toBe('JV_PAYMENT_REQUEST_CHANGED');
  expect(await payments(t.id)).toHaveLength(1);
});

it('uses different keys for intentional equal payments and preserves unkeyed requests', async () => {
  const t = await tranche();
  const responses = await Promise.all([pay(t.id, body(randomUUID())), pay(t.id, body(randomUUID())), pay(t.id, body()), pay(t.id, body())]);
  for (const response of responses) read(response, 201);
  expect(new Set(responses.map(r => r.json().voucherId)).size).toBe(4);
  expect(await payments(t.id)).toHaveLength(4);
});

it('scopes request keys to the authenticated creator and exact tranche', async () => {
  const a = await tranche();
  const b = await tranche();
  const request = body(randomUUID());
  const first = read(await pay(a.id, request), 201);
  const second = read(await pay(a.id, request, w.owner), 201);
  const other = read(await pay(b.id, request), 201);
  expect(new Set([first.voucherId, second.voucherId, other.voucherId]).size).toBe(3);
  expect(read(await pay(a.id, request))).toEqual({ voucherId: first.voucherId, replayed: true });
  expect(read(await pay(a.id, request, w.owner))).toEqual({ voucherId: second.voucherId, replayed: true });
  expect(read(await pay(b.id, request))).toEqual({ voucherId: other.voucherId, replayed: true });
  expect(read(await pay(a.id, request, w.manager), 403).code).toBe('FORBIDDEN');
});

it('replays the original cancelled voucher even after closure and a change to the default narration', async () => {
  const t = await tranche();
  const request = body(randomUUID());
  const original = read(await pay(t.id, request), 201);
  read(await go(w.accountant, 'POST', '/api/vouchers/' + original.voucherId + '/discard', {}));
  read(await go(w.manager, 'PATCH', '/api/jv/tranches/' + t.id, { name: 'Revised deposit label', kind: 'deposit', amountPaise: 1_000_000, requires: [] }));
  read(await go(w.manager, 'PATCH', '/api/jv/' + t.agreementId, { status: 'closed' }));
  expect(read(await pay(t.id, { ...request, narration: null }))).toEqual({ voucherId: original.voucherId, replayed: true });
  expect(await payments(t.id)).toHaveLength(1);
  expect(read(await go(w.accountant, 'GET', '/api/vouchers/' + original.voucherId))).toMatchObject({ status: 'cancelled', journalEntryId: null });
});

it('returns a reversed original voucher instead of creating another partial payment', async () => {
  const t = await tranche();
  const request = body(randomUUID());
  const original = read(await pay(t.id, request), 201);
  await attachReceipt(w, original.voucherId);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    read(await go(actor, 'POST', '/api/vouchers/' + original.voucherId + '/' + action, {}));
  read(await go(w.owner, 'POST', '/api/vouchers/' + original.voucherId + '/cancel', { comment: 'Fictional payment reversal' }));
  const ended = read(await go(w.accountant, 'GET', '/api/vouchers/' + original.voucherId));
  expect(ended.status).toBe('cancelled');
  expect(ended.journalEntryId).toBeTruthy();
  expect(read(await pay(t.id, request))).toEqual({ voucherId: original.voucherId, replayed: true });
  expect(await payments(t.id)).toHaveLength(1);
});

it('looks up only the current actor’s request for the exact tranche without requiring an open agreement', async () => {
  const a = await tranche();
  const b = await tranche();
  const request = body(randomUUID());
  const created = read(await pay(a.id, request), 201);
  const lookup = (id: string, actor = w.accountant, key = request.requestId) => go(actor, 'GET', `/api/jv/tranches/${id}/payment-requests/${key}`);
  expect(read(await lookup(a.id))).toEqual({ voucherId: created.voucherId });
  expect(read(await lookup(a.id, w.owner))).toEqual({ voucherId: null });
  expect(read(await lookup(b.id))).toEqual({ voucherId: null });
  expect(read(await lookup(a.id, w.accountant, randomUUID()))).toEqual({ voucherId: null });
  expect(read(await lookup(a.id, w.manager), 403).code).toBe('FORBIDDEN');
  expect(read(await lookup(a.id, w.supervisor), 403).code).toBe('FORBIDDEN');
  const anonymous = await w.app.inject({ method: 'GET', url: `/api/jv/tranches/${a.id}/payment-requests/${request.requestId}` });
  expect(anonymous.statusCode).toBe(401);
  read(await go(w.manager, 'PATCH', '/api/jv/' + a.agreementId, { status: 'closed' }));
  expect(read(await lookup(a.id))).toEqual({ voucherId: created.voucherId });
  expect(await payments(a.id)).toHaveLength(1);
});

it('waits for an in-flight payment before answering its read-only lookup', async () => {
  const t = await tranche();
  const request = body(randomUUID());
  await w.db.execute(sql`create function test_gate_jv_request() returns trigger language plpgsql as $$
    begin perform pg_advisory_xact_lock(918217); return NEW; end $$`);
  await w.db.execute(sql`create trigger test_gate_jv_request before insert on jv_tranche_payments for each row execute function test_gate_jv_request()`);
  let unlock!: () => void, locked!: () => void;
  const ready = new Promise<void>(resolve => { locked = resolve; });
  const release = new Promise<void>(resolve => { unlock = resolve; });
  const blocker = w.db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(918217)`);
    locked();
    await release;
  });
  await ready;
  let saving: ReturnType<typeof pay> | undefined;
  let lookup: ReturnType<typeof go> | undefined;
  const wait = async (advisory: boolean) => {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and ${advisory ? sql`wait_event='advisory'` : sql`wait_event<>'advisory'`}) as waiting`);
      if (state.rows[0]!.waiting) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('Expected database lock was not reached');
  };
  try {
    saving = Promise.resolve(pay(t.id, request));
    await wait(true);
    lookup = Promise.resolve(go(w.accountant, 'GET', `/api/jv/tranches/${t.id}/payment-requests/${request.requestId}`));
    await wait(false);
    unlock();
    await blocker;
    const created = read(await saving, 201);
    expect(read(await lookup)).toEqual({ voucherId: created.voucherId });
    expect(await payments(t.id)).toHaveLength(1);
  } finally {
    unlock();
    await blocker;
    await Promise.allSettled([saving, lookup]);
    await w.db.execute(sql`drop trigger test_gate_jv_request on jv_tranche_payments`);
    await w.db.execute(sql`drop function test_gate_jv_request()`);
  }
});

it('rejects invalid request keys before writing and leaves legacy keys null', async () => {
  const t = await tranche();
  expect(read(await pay(t.id, { ...body(), requestId: 'invalid' }), 400).code).toBe('VALIDATION');
  expect(await payments(t.id)).toHaveLength(0);
  read(await pay(t.id, body()), 201);
  expect((await payments(t.id))[0]).toMatchObject({ requestId: null, requestFingerprint: null });
});

it('compares normalized intent and allows a corrected request when the earlier attempt never saved', async () => {
  const t = await tranche();
  const request = body(randomUUID());
  expect(read(await pay(t.id, { ...request, amountPaise: 2_000_000 }), 422).code).toBe('TRANCHE_EXCEEDED');
  expect(await payments(t.id)).toHaveLength(0);
  const first = read(await pay(t.id, { ...request, narration: '  Fictional agreed deposit  ' }), 201);
  expect(read(await pay(t.id, { ...request, requestId: request.requestId!.toUpperCase(), cashBankAccountId: request.cashBankAccountId!.toUpperCase(), narration: 'Fictional agreed deposit' })))
    .toEqual({ voucherId: first.voucherId, replayed: true });
  expect(await payments(t.id)).toHaveLength(1);
});

it.each(['lookup', 'retry', 'new'] as const)('refuses a %s after a session switch before revealing or creating a voucher', async action => {
  const t = await tranche();
  const request = { ...body(randomUUID()), expectedOperatorId: w.accountant.id };
  const url = '/api/jv/tranches/' + t.id + '/payment-requests/' + request.requestId + '?expectedOperatorId=' + request.expectedOperatorId;
  // A payment initiated by the previous client must also recover after an update.
  const created = action === 'new' ? null : read(await pay(t.id, body(request.requestId)), 201);
  const result = action === 'lookup' ? await go(w.owner, 'GET', url) : await pay(t.id, request, w.owner);
  expect(read(result, 409)).toMatchObject({ code: 'JV_PAYMENT_OPERATOR_CHANGED' });
  expect(result.json()).not.toHaveProperty('voucherId');
  if (created) {
    expect(result.body).not.toContain(created.voucherId);
    expect(read(await go(w.accountant, 'GET', url))).toEqual({ voucherId: created.voucherId });
    expect(read(await pay(t.id, { ...request, expectedOperatorId: w.accountant.id.toUpperCase() })))
      .toEqual({ voucherId: created.voucherId, replayed: true });
  }
  expect(await payments(t.id)).toHaveLength(created ? 1 : 0);
});

it('rejects an invalid opening operator on payment and lookup while enforcing voucher permissions first', async () => {
  const t = await tranche();
  const request = { ...body(randomUUID()), expectedOperatorId: 'bad' };
  const url = '/api/jv/tranches/' + t.id + '/payment-requests/' + request.requestId + '?expectedOperatorId=bad';
  expect((await pay(t.id, request, w.manager)).statusCode).toBe(403);
  expect((await go(w.manager, 'GET', url)).statusCode).toBe(403);
  expect((await pay(t.id, request)).statusCode).toBe(400);
  expect((await go(w.accountant, 'GET', url)).statusCode).toBe(400);
  expect(await payments(t.id)).toHaveLength(0);
});
