import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { systemAccount } from '../accounting/accounts.js';
import { projects, parties } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let projectId: string;
let otherProjectId: string;
let sequence = 0;
const date = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: object) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1130', '2160']) w.A[code] = (await systemAccount(w.db, code)).id;
  const rows = await w.db.insert(projects).values(['UNIT-REC-A', 'UNIT-REC-B'].map(code => ({
    code, name: 'Fictional unit recovery ' + code, type: 'development' as const, reraNo: 'P-BPL-26-0099', stateCode: '23', siteAddress: 'Fictional Bhopal site',
  }))).returning({ id: projects.id });
  projectId = rows[0]!.id;
  otherProjectId = rows[1]!.id;
});
afterAll(async () => { await w?.ctx.close(); });

const list = (id = projectId, user = w.accountant) => go(user, 'GET', '/api/units?projectId=' + id);
async function unit(project = projectId, unitNo = 'REC-' + ++sequence) {
  return ok(await go(w.owner, 'POST', '/api/units', {
    projectId: project, unitNo, unitType: '2BHK', areaSqft: '1000', ratePaise: 400_000,
  }), 201);
}
const hold = (id: string, client: object = { partyId: w.clientId }, user = w.accountant) => go(user, 'POST', '/api/bookings', {
  unitId: id, client, bookingDate: date, agreementValuePaise: 400_000_000, gstBps: 500,
  stages: [{ name: 'Booking', bps: 1000 }, { name: 'Handover', bps: 9000 }],
});
const get = (id: string, user = w.accountant) => go(user, 'GET', '/api/bookings/' + id);
const cancel = (id: string, user = w.owner) => go(user, 'POST', '/api/bookings/' + id + '/cancel', { reason: 'Fictional recovery cancellation' });
const receipt = (id: string) => go(w.accountant, 'POST', '/api/bookings/' + id + '/receipts', {
  kind: 'token', date, cashBankAccountId: w.A['1110'], amountPaise: 100_000,
});
const ledger = (partyId: string, code: string) => go(w.accountant, 'GET', '/api/reports/ledger?' + new URLSearchParams({
  accountId: w.A[code]!, partyId, projectId, from: date, to: date,
}));

it('commits only one concurrent hold and buyer and creates no receipt or ledger effect', async () => {
  const u = await unit();
  const before = await w.db.select({ n: sql<number>`count(*)::int` }).from(parties);
  const attempts = await Promise.all([
    hold(u.id, { name: 'Fictional competing buyer one' }), hold(u.id, { name: 'Fictional competing buyer two' }),
  ]);
  expect(attempts.map(r => r.statusCode).sort()).toEqual([201, 409]);
  const winner = attempts.find(r => r.statusCode === 201)!.json();
  expect(attempts.find(r => r.statusCode === 409)!.json().code).toBe('UNIT_NOT_AVAILABLE');
  expect(await w.db.select({ id: bookings.id }).from(bookings).where(eq(bookings.unitId, u.id))).toHaveLength(1);
  const after = await w.db.select({ n: sql<number>`count(*)::int` }).from(parties);
  expect(after[0]!.n).toBe(before[0]!.n + 1);
  expect(winner).toMatchObject({ kind: 'unit', stage: 'pre_booking', agreementDate: null, unitId: u.id });
  expect(winner.receipts).toEqual([]);
  expect(winner.money).toMatchObject({ demandedPaise: 0, collectedPaise: 0, advanceHeldPaise: 0 });
  for (const code of ['1130', '2160']) {
    const l = ok(await ledger(winner.clientPartyId, code));
    expect(l.rows).toEqual([]);
    expect(l.closingPaise).toBe(0);
  }
});

it('finds the exact held unit by project even when another project reuses its unit number', async () => {
  const a = await unit(projectId, 'SAME-101');
  const b = await unit(otherProjectId, 'SAME-101');
  const first = ok(await hold(a.id), 201);
  const second = ok(await hold(b.id), 201);
  expect(ok(await list()).filter((r: { id: string }) => r.id === a.id)).toEqual([
    expect.objectContaining({ id: a.id, projectId, bookingId: first.id, bookingNo: first.bookingNo, status: 'held' }),
  ]);
  expect(ok(await list(otherProjectId)).filter((r: { id: string }) => r.id === b.id)).toEqual([
    expect.objectContaining({ id: b.id, projectId: otherProjectId, bookingId: second.id, bookingNo: second.bookingNo, status: 'held' }),
  ]);
  expect(ok(await get(first.id))).toMatchObject({ unitId: a.id, projectId });
  expect(ok(await get(second.id))).toMatchObject({ unitId: b.id, projectId: otherProjectId });
  for (const user of [w.owner, w.manager, w.accountant]) {
    ok(await list(projectId, user));
    ok(await get(first.id, user));
  }
  for (const res of [await list(projectId, w.supervisor), await get(first.id, w.supervisor), await hold(a.id, { partyId: w.clientId }, w.supervisor)]) {
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
  }
});

it('keeps cancellation history and prevents a duplicate cancel from releasing a later hold', async () => {
  const u = await unit();
  const first = ok(await hold(u.id), 201);
  const denied = await cancel(first.id, w.accountant);
  expect(denied.statusCode).toBe(403);
  expect(ok(await get(first.id)).stage).toBe('pre_booking');
  const cancelled = ok(await cancel(first.id));
  expect(cancelled).toMatchObject({ stage: 'cancelled', holdUntil: null, cancelReason: 'Fictional recovery cancellation' });
  expect(ok(await list()).find((r: { id: string }) => r.id === u.id)).toMatchObject({ status: 'available', bookingId: null });
  const second = ok(await hold(u.id), 201);
  const repeated = await cancel(first.id);
  expect(repeated.statusCode).toBe(409);
  expect(repeated.json().code).toBe('INVALID_TRANSITION');
  expect(ok(await list()).find((r: { id: string }) => r.id === u.id)).toMatchObject({ status: 'held', bookingId: second.id });
  expect(ok(await get(first.id))).toMatchObject({ stage: 'cancelled', bookingNo: first.bookingNo });
  expect(ok(await get(second.id))).toMatchObject({ stage: 'pre_booking', agreementDate: null, receipts: [] });
  expect(await w.db.select({ id: bookings.id }).from(bookings).where(eq(bookings.unitId, u.id))).toHaveLength(2);
});

it('keeps a hold until a pending receipt is discarded and retains its voucher history', async () => {
  const u = await unit();
  const b = ok(await hold(u.id), 201);
  const r = ok(await receipt(b.id), 201);
  const refused = await cancel(b.id);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().code).toBe('RECEIPT_IN_PROGRESS');
  expect(ok(await get(b.id))).toMatchObject({ stage: 'pre_booking' });
  ok(await go(w.accountant, 'POST', '/api/vouchers/' + r.voucherId + '/discard', {}));
  const ended = ok(await cancel(b.id));
  expect(ended.receipts).toEqual([expect.objectContaining({ voucherId: r.voucherId, voucherStatus: 'cancelled', amountPaise: 100_000 })]);
  expect(ended.money).toMatchObject({ collectedPaise: 0, advanceHeldPaise: 0 });
  const replacement = ok(await hold(u.id), 201);
  expect(replacement.receipts).toEqual([]);
  expect(ok(await get(b.id)).receipts[0].voucherId).toBe(r.voucherId);
});

it('retains posted advance and ledger history on the cancelled booking without transferring it to a new hold', async () => {
  const u = await unit();
  const b = ok(await hold(u.id), 201);
  const r = ok(await receipt(b.id), 201);
  expect((await upload(w.app, w.accountant, { docType: 'voucher', docId: r.voucherId }, { filename: 'fictional-slip.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' })).statusCode).toBe(201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    ok(await go(user, 'POST', '/api/vouchers/' + r.voucherId + '/' + action, {}));
  const before = ok(await ledger(b.clientPartyId, '2160'));
  expect(before.rows).toContainEqual(expect.objectContaining({ creditPaise: 100_000 }));
  const ended = ok(await cancel(b.id));
  expect(ended.money).toMatchObject({ advanceHeldPaise: 100_000, collectedPaise: 100_000 });
  expect(ended.receipts).toEqual([expect.objectContaining({ voucherId: r.voucherId, voucherStatus: 'posted', amountPaise: 100_000 })]);
  const replacement = ok(await hold(u.id), 201);
  expect(replacement.clientPartyId).toBe(b.clientPartyId);
  expect(replacement.receipts).toEqual([]);
  expect(replacement.money).toMatchObject({ advanceHeldPaise: 0, collectedPaise: 0 });
  expect(ok(await ledger(b.clientPartyId, '2160'))).toEqual(before);
  const refused = await receipt(b.id);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().code).toBe('BOOKING_CANCELLED');
});

it('refuses cancellation until the stage invoice is discarded and retains the original invoice reference', async () => {
  const u = await unit();
  const b = ok(await hold(u.id), 201);
  const demand = ok(await go(w.accountant, 'POST', `/api/bookings/${b.id}/stages/${b.stages[0].id}/demand`, { invoiceDate: date, earlyReason: 'Fictional booking stage' }), 201);
  const refused = await cancel(b.id);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().code).toBe('BOOKING_HAS_INVOICES');
  expect(ok(await list()).find((row: { id: string }) => row.id === u.id)).toMatchObject({ status: 'held', bookingId: b.id });
  ok(await go(w.accountant, 'POST', '/api/sales-invoices/' + demand.invoiceId + '/discard', {}));
  const ended = ok(await cancel(b.id));
  expect(ended.stages[0]).toMatchObject({ invoiceId: demand.invoiceId, invoiceStatus: 'cancelled' });
  const next = ok(await hold(u.id), 201);
  expect(next.stages.every((stage: { invoiceId: string | null }) => stage.invoiceId === null)).toBe(true);
  expect(ok(await get(b.id)).stages[0].invoiceId).toBe(demand.invoiceId);
});

it('keeps a registered sale occupied when a stale cancellation is submitted', async () => {
  const u = await unit();
  const b = ok(await hold(u.id), 201);
  ok(await go(w.owner, 'POST', '/api/bookings/' + b.id + '/agreement', { agreementDate: date }));
  ok(await go(w.owner, 'POST', '/api/bookings/' + b.id + '/register', { registeredOn: date }));
  const refused = await cancel(b.id);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().code).toBe('SALE_REGISTERED');
  expect(ok(await get(b.id))).toMatchObject({ registeredOn: date, stage: 'booked' });
  expect(ok(await list()).find((row: { id: string }) => row.id === u.id)).toMatchObject({ status: 'sold', bookingId: b.id });
  const duplicate = await hold(u.id);
  expect(duplicate.statusCode).toBe(409);
  expect(duplicate.json().code).toBe('UNIT_NOT_AVAILABLE');
});
