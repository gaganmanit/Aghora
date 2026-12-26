import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { projects } from '../db/schema/masters.js';
import { bookingReceipts } from '../db/schema/sales.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld, projectId: string, sequence = 0;
const date = todayIst();
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: object) => call(w.app, actor, method, path, body);
const read = (response: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(response.statusCode, response.body).toBe(status); return response.json();
};
beforeAll(async () => {
  w = await billWorld();
  projectId = (await w.db.insert(projects).values({ code: 'BOOK-MONEY-RECOVERY', name: 'Fictional receipt recovery development',
    type: 'development', reraNo: 'P-BPL-26-0099', stateCode: '23', siteAddress: 'Fictional Bhopal site' }).returning({ id: projects.id }))[0]!.id;
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

async function booking() {
  const n = ++sequence;
  const unit = read(await go(w.owner, 'POST', '/api/units', { projectId, unitNo: 'MONEY-' + n,
    unitType: 'Fictional unit', areaSqft: '100', ratePaise: 10000 }), 201);
  return read(await go(w.accountant, 'POST', '/api/bookings', { unitId: unit.id,
    client: { name: 'Fictional receipt buyer ' + n, stateCode: '23' }, bookingDate: date,
    agreementValuePaise: 1_000_000, gstBps: 0, stages: [{ name: 'Fictional measured stage', bps: 10000 }] }), 201);
}
const body = (requestId?: string) => ({ kind: 'token' as const, date, cashBankAccountId: w.A['1110'], amountPaise: 100_000,
  ...(requestId ? { requestId, expectedOperatorId: w.accountant.id } : {}) });
const receipt = (id: string, input: object, actor = w.accountant) => go(actor, 'POST', `/api/bookings/${id}/receipts`, input);
const adjust = (id: string, input: object, actor = w.accountant) => go(actor, 'POST', `/api/bookings/${id}/adjust-advance`, input);
const rows = (id: string) => w.db.select().from(bookingReceipts).where(eq(bookingReceipts.bookingId, id));
async function totals(id: string) {
  const [result] = (await w.db.execute<{ receipts: number; vouchers: number; journals: number; audits: number }>(sql`
    select (select count(*)::int from booking_receipts where booking_id=${id}) receipts,
      (select count(*)::int from vouchers v join booking_receipts r on r.voucher_id=v.id where r.booking_id=${id}) vouchers,
      (select count(*)::int from journal_entries) journals, (select count(*)::int from audit_log) audits`)).rows;
  return result!;
}
async function postVoucher(id: string) {
  await attachReceipt(w, id);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    read(await go(actor, 'POST', `/api/vouchers/${id}/${action}`, {}));
}
async function adjustable() {
  const b = await booking();
  const paid = read(await receipt(b.id, { ...body(), amountPaise: 200_000 }), 201);
  await postVoucher(paid.voucherId);
  read(await go(w.owner, 'POST', `/api/bookings/${b.id}/agreement`, { agreementDate: date }));
  const demand = read(await go(w.accountant, 'POST', `/api/bookings/${b.id}/stages/${b.stages[0].id}/demand`, { invoiceDate: date, earlyReason: 'Fictional booking stage' }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    read(await go(actor, 'POST', `/api/sales-invoices/${demand.invoiceId}/${action}`, {}));
  expect(read(await go(w.accountant, 'GET', `/api/bookings/${b.id}`)).money).toMatchObject({ advanceHeldPaise: 200_000, outstandingPaise: 1_000_000 });
  return b;
}

it('keeps legacy intentional equal receipts independent, demonstrating why a lost reply needs a request key', async () => {
  const b = await booking();
  const first = read(await receipt(b.id, body()), 201);
  const second = read(await receipt(b.id, body()), 201);
  expect(first.voucherId).not.toBe(second.voucherId);
  expect(await rows(b.id)).toHaveLength(2);
  expect(read(await go(w.accountant, 'GET', `/api/vouchers/${first.voucherId}`))).toMatchObject({ status: 'draft', journalEntryId: null });
  expect(read(await go(w.accountant, 'GET', `/api/vouchers/${second.voucherId}`))).toMatchObject({ status: 'draft', journalEntryId: null });
});

it('returns the original receipt voucher after a committed first response is lost without another row or audit', async () => {
  const b = await booking(), request = body(randomUUID());
  const first = read(await receipt(b.id, request), 201); // The client never receives this response.
  const before = await totals(b.id);
  expect(read(await receipt(b.id, request))).toMatchObject({ voucherId: first.voucherId, replayed: true });
  expect(await totals(b.id)).toEqual(before);
});

it('serializes concurrent identical receipt requests into one draft voucher', async () => {
  const b = await booking(), request = body(randomUUID());
  const responses = await Promise.all([receipt(b.id, request), receipt(b.id, request)]);
  expect(responses.map(r => r.statusCode).sort()).toEqual([200, 201]);
  expect(new Set(responses.map(r => r.json().voucherId)).size).toBe(1);
  expect(await rows(b.id)).toHaveLength(1);
});

it('does not treat a changed amount as a retry of an existing receipt', async () => {
  const b = await booking(), request = body(randomUUID());
  read(await receipt(b.id, request), 201);
  const before = await totals(b.id);
  expect(read(await receipt(b.id, { ...request, amountPaise: request.amountPaise + 1 }), 409).code).toBe('BOOKING_MONEY_REQUEST_CHANGED');
  expect(await totals(b.id)).toEqual(before);
});

it('allows distinct request keys for intentionally equal receipts', async () => {
  const b = await booking();
  const first = read(await receipt(b.id, body(randomUUID())), 201);
  const second = read(await receipt(b.id, body(randomUUID())), 201);
  expect(first.voucherId).not.toBe(second.voucherId);
  expect(await rows(b.id)).toHaveLength(2);
});

it('legacy adjustment reserves the available advance and a second unkeyed attempt is refused', async () => {
  const b = await adjustable(), request = { date, amountPaise: 200_000 };
  const first = read(await adjust(b.id, request), 201);
  expect(read(await adjust(b.id, request), 422).code).toBe('ADVANCE_EXCEEDED');
  expect((await rows(b.id)).filter(r => r.kind === 'advance_adjustment')).toEqual([expect.objectContaining({ voucherId: first.voucherId, amountPaise: 200_000 })]);
});

it('replays the adjustment before its own pending reservation makes the free advance zero', async () => {
  const b = await adjustable(), request = { date, amountPaise: 200_000, requestId: randomUUID(), expectedOperatorId: w.accountant.id };
  const first = read(await adjust(b.id, request), 201);
  const before = await totals(b.id);
  expect(read(await adjust(b.id, request))).toMatchObject({ voucherId: first.voucherId, replayed: true });
  expect(await totals(b.id)).toEqual(before);
  expect((await rows(b.id)).filter(r => r.kind === 'advance_adjustment')).toHaveLength(1);
});

it.each(['receipt', 'adjustment'] as const)('rejects a different signed-in actor before creating a %s', async kind => {
  const b = kind === 'receipt' ? await booking() : await adjustable();
  const before = await totals(b.id);
  const request = { ...(kind === 'receipt' ? body() : { date, amountPaise: 100_000 }), requestId: randomUUID(), expectedOperatorId: w.accountant.id };
  const response = await (kind === 'receipt' ? receipt(b.id, request, w.owner) : adjust(b.id, request, w.owner));
  expect(read(response, 409).code).toBe('BOOKING_MONEY_OPERATOR_CHANGED');
  expect(await totals(b.id)).toEqual(before);
});

it('looks up a cancelled voucher only for its original operator and booking, without exposing a fingerprint', async () => {
  const b = await booking(), other = await booking(), requestId = randomUUID();
  const url = (id: string, actor: Signed) => '/api/bookings/' + id + '/money-requests/' + requestId + '?expectedOperatorId=' + actor.id;
  const saved = read(await receipt(b.id, body(requestId)), 201);
  read(await go(w.accountant, 'POST', '/api/vouchers/' + saved.voucherId + '/discard', {}));
  expect(read(await go(w.accountant, 'GET', url(b.id, w.accountant)))).toEqual({ voucherId: saved.voucherId, status: 'cancelled', kind: 'token' });
  expect(read(await go(w.accountant, 'GET', url(other.id, w.accountant)))).toEqual({ voucherId: null });
  expect(read(await go(w.owner, 'GET', url(b.id, w.owner)))).toEqual({ voucherId: null });
  expect(read(await go(w.owner, 'GET', url(b.id, w.accountant)), 409).code).toBe('BOOKING_MONEY_OPERATOR_CHANGED');
  read(await go(w.manager, 'GET', url(b.id, w.manager)), 403);
  expect(read(await receipt(b.id, body(requestId)))).toMatchObject({ voucherId: saved.voucherId, replayed: true });
  expect(await rows(b.id)).toHaveLength(1);
});

it('rejects a receipt key reused as an adjustment, or with a different bank, narration or payment type', async () => {
  const b = await booking(), requestId = randomUUID(), request = body(requestId);
  const saved = read(await receipt(b.id, request), 201);
  const same = { ...request, requestId: requestId.toUpperCase(), cashBankAccountId: request.cashBankAccountId!.toUpperCase(), narration: null };
  expect(read(await receipt(b.id, same))).toEqual({ voucherId: saved.voucherId, replayed: true });
  for (const change of [{ kind: 'payment' }, { cashBankAccountId: w.A['1160'] }, { narration: 'Changed reference' }]) {
    expect(read(await receipt(b.id, { ...request, ...change }), 409).code).toBe('BOOKING_MONEY_REQUEST_CHANGED');
  }
  expect(read(await adjust(b.id, { requestId, date, amountPaise: request.amountPaise, expectedOperatorId: w.accountant.id }), 409).code).toBe('BOOKING_MONEY_REQUEST_CHANGED');
  expect(await rows(b.id)).toHaveLength(1);
});

it('requires the opening operator on new keyed receipts without changing legacy unkeyed callers', async () => {
  const b = await booking();
  read(await receipt(b.id, { ...body(), requestId: randomUUID() }), 400);
  read(await adjust(b.id, { date, amountPaise: 100, requestId: randomUUID() }), 400);
  expect(await rows(b.id)).toHaveLength(0);
});

it('recovers the original voucher after cancellation while rejecting new receipts and adjustments on that booking', async () => {
  const b = await booking(), request = body(randomUUID());
  const saved = read(await receipt(b.id, request), 201);
  read(await go(w.accountant, 'POST', '/api/vouchers/' + saved.voucherId + '/discard', {}));
  read(await go(w.owner, 'POST', '/api/bookings/' + b.id + '/cancel', { reason: 'Fictional buyer withdrew' }));
  const before = await totals(b.id);
  expect(read(await receipt(b.id, request))).toEqual({ voucherId: saved.voucherId, replayed: true });
  expect(read(await receipt(b.id, body(randomUUID())), 409).code).toBe('BOOKING_CANCELLED');
  const input = { date, amountPaise: 100, expectedOperatorId: w.accountant.id, requestId: randomUUID() };
  expect(read(await adjust(b.id, input), 409).code).toBe('BOOKING_CANCELLED');
  expect(await totals(b.id)).toEqual(before);
});
