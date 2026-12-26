import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFLICT_MESSAGES, ERROR_MESSAGES } from '@aghora/shared';
import { postedBill, postedPayment } from '../test/bills.js';
import { journalLines } from '../db/schema/accounting.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor, issuedWorkOrder, postedRaBill, verifiedMeasurement } from '../test/workOrders.js';

/**
 * Pass 12, 4.4 (research V2): one payment for a contractor's bills on several jobs. One draft
 * voucher, one Dr 2110 line per project and one Cr bank; settlement stays oldest first. Fictional names.
 */
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const refused = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
  return JSON.parse(res.body);
};

let w: BillWorld;
let kishan: string;
type Bill = { kind: 'ra_bill' | 'purchase_bill'; id: string; docNo: string; netPaise: number };
let raHere: Bill, raThere: Bill, pb: Bill;
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const pay = (u: Signed, bills: Array<{ kind: string; id: string; amountPaise: number }>, extra: Record<string, unknown> = {}) =>
  go(u, 'POST', `/api/parties/${kishan}/pay-bills`, { date: '2026-12-20', cashBankAccountId: w.A['1110'], bills, requestId: randomUUID(), ...extra });
const status = async (b: Bill) => ok(await go(w.accountant, 'GET', `/api/${b.kind === 'ra_bill' ? 'ra-bills' : 'purchase-bills'}/${b.id}/payable`));

beforeAll(async () => {
  w = await billWorld();
  // The supervisor measures on both sites.
  ok(await call(w.app, w.owner, 'PUT', `/api/users/${w.supervisor.id}/projects`, { projectIds: [w.projectId, w.otherProjectId] }));
  // The books start on 2026-11-01 (an opening with one old supplier bill).
  const opening = ok(await go(w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-11-01', requestId: randomUUID() }), 201).opening.id;
  const current = ok(await go(w.accountant, 'GET', '/api/opening-balances/current'));
  ok(await call(w.app, w.accountant, 'PUT', `/api/opening-balances/${opening}/sections/party_dues`, {
    rows: [
      { partyId: w.vendorId, creditPaise: 100_000, docNo: 'OLD-1', docDate: '2026-10-20', ref: { kind: 'bill' } },
      { partyId: w.contractorId, projectId: w.projectId, debitPaise: 100_000, ref: { kind: 'advance_paid' } },
    ],
    expectedRevision: current.opening.updatedAt,
  }));
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await go(u, 'POST', `/api/opening-balances/${opening}/${action}`, {}));

  kishan = await contractor(w, 'Kishan Brick Labour (fictional)', 'AAAPK4444K');
  // 10 cum at ₹1,200 less 5% retention and 1% TDS: ₹11,280 each.
  const here = await issuedWorkOrder(w, kishan, 'Brickwork, Verma House');
  await verifiedMeasurement(w, here, '2026-12-05', '10');
  const a = await postedRaBill(w, here.id, '2026-12-06');
  const there = await issuedWorkOrder(w, kishan, 'Brickwork, Sharma Villa', { projectId: w.otherProjectId });
  await verifiedMeasurement(w, there, '2026-12-07', '10');
  const b = await postedRaBill(w, there.id, '2026-12-08');
  raHere = { kind: 'ra_bill', id: a.id, docNo: a.docNo, netPaise: a.netPayablePaise };
  raThere = { kind: 'ra_bill', id: b.id, docNo: b.docNo, netPaise: b.netPayablePaise };
  expect(raHere.netPaise + raThere.netPaise).toBe(2_256_000);
  // His bill for bricks he supplied on the second site makes the three ₹42,000.
  const pbId = await postedBill(w, kishan, 'KBL-12', '2026-12-09', 1_944_000, w.otherProjectId);
  pb = { kind: 'purchase_bill', id: pbId, docNo: 'KBL-12', netPaise: 1_944_000 };
}, 180_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('one payment for several bills (4.4)', () => {
  it('lists his open bills oldest first with what each can take now', async () => {
    const list = ok(await go(w.accountant, 'GET', `/api/parties/${kishan}/pay-bills`));
    expect(list.bills.map((b: { id: string; payNowPaise: number }) => [b.id, b.payNowPaise])).toEqual([[raHere.id, raHere.netPaise], [raThere.id, raThere.netPaise], [pb.id, pb.netPaise]]);
    expect(list.bills[1]).toMatchObject({ kind: 'ra_bill', docNo: raThere.docNo, projectId: w.otherProjectId, projectName: 'Sharma Villa' });
    expect((await go(w.manager, 'GET', `/api/parties/${kishan}/pay-bills`)).statusCode).toBe(403);
  });

  it('₹42,000 across three bills on two projects is one voucher that settles all three', async () => {
    const bills = [raHere, raThere, pb].map((b) => ({ kind: b.kind, id: b.id, amountPaise: b.netPaise }));
    const v = ok(await pay(w.accountant, bills), 201);
    expect(v).toMatchObject({ type: 'payment', status: 'draft', projectId: null, narration: `Payment against ${raHere.docNo}, ${raThere.docNo}, KBL-12`, amountPaise: 4_200_000 });
    expect(v.lines).toEqual([
      expect.objectContaining({ accountId: w.A['2110'], partyId: kishan, projectId: w.projectId, debitPaise: raHere.netPaise }),
      expect.objectContaining({ accountId: w.A['2110'], partyId: kishan, projectId: w.otherProjectId, debitPaise: raThere.netPaise + pb.netPaise }),
      expect.objectContaining({ accountId: w.A['1110'], creditPaise: 4_200_000 }),
    ]);
    // While it waits, nothing more can be paid on these bills.
    expect((await status(raHere)).payNowPaise).toBe(0);
    await attachReceipt(w, v.id);
    let posted: { journalEntryId: string } | undefined;
    for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) posted = ok(await go(u, 'POST', `/api/vouchers/${v.id}/${action}`, {}));
    for (const b of [raHere, raThere, pb]) expect(await status(b)).toMatchObject({ status: 'paid', openPaise: 0 });
    const lines = await w.db.select().from(journalLines).where(eq(journalLines.entryId, posted!.journalEntryId));
    expect(lines).toHaveLength(3);
    expect(ok(await go(w.accountant, 'GET', `/api/parties/${kishan}/pay-bills`)).bills).toEqual([]);
  });
});

describe('what a several-bill payment refuses', () => {
  let one: Bill, two: Bill;
  beforeAll(async () => {
    const wo = await issuedWorkOrder(w, kishan, 'Brick parapet, Verma House');
    await verifiedMeasurement(w, wo, '2026-12-10', '10');
    const a = await postedRaBill(w, wo.id, '2026-12-11');
    one = { kind: 'ra_bill', id: a.id, docNo: a.docNo, netPaise: a.netPayablePaise };
    const p = await postedBill(w, kishan, 'KBL-13', '2026-12-12', 500_000, w.otherProjectId);
    two = { kind: 'purchase_bill', id: p, docNo: 'KBL-13', netPaise: 500_000 };
  }, 90_000);

  it("more than a bill's pay-now is refused", async () => {
    const res = refused(await pay(w.accountant, [{ kind: 'ra_bill', id: one.id, amountPaise: one.netPaise + 1 }]), 422, 'PAY_MORE_THAN_DUE');
    expect(res.message).toBe(ERROR_MESSAGES.PAY_BILL_MORE_THAN_DUE(one.docNo, '₹11,280'));
    refused(await pay(w.accountant, [{ kind: 'ra_bill', id: raHere.id, amountPaise: 100 }]), 422, 'PAY_MORE_THAN_DUE');
    // Another party's bill, or one not posted, is not his to pay here.
    refused(await pay(w.accountant, [{ kind: 'purchase_bill', id: randomUUID(), amountPaise: 100 }]), 422, 'UNKNOWN_REFERENCE');
    refused(await pay(w.accountant, [{ kind: 'ra_bill', id: one.id, amountPaise: 100 }], { cashBankAccountId: w.A['5100'] }), 422, 'PAYMENT_ACCOUNT');
  });

  it('dated before the opening is refused', async () => {
    refused(await pay(w.accountant, [{ kind: 'ra_bill', id: one.id, amountPaise: 100 }], { date: '2026-10-31' }), 422, 'BEFORE_OPENING');
  });

  it('a bill in a waiting voucher cannot be cancelled', async () => {
    const v = ok(await pay(w.accountant, [{ kind: 'ra_bill', id: one.id, amountPaise: 1_000_000 }, { kind: 'purchase_bill', id: two.id, amountPaise: 500_000 }]), 201);
    refused(await go(w.owner, 'POST', `/api/ra-bills/${one.id}/cancel`, { comment: 'Entered twice' }), 409, 'BILL_PAYMENT_WAITING');
    refused(await go(w.owner, 'POST', `/api/purchase-bills/${two.id}/cancel`, { comment: 'Entered twice' }), 409, 'BILL_PAYMENT_WAITING');
    // A second payment cannot take what the first is waiting to pay.
    refused(await pay(w.accountant, [{ kind: 'ra_bill', id: one.id, amountPaise: 300_000 }]), 422, 'PAY_MORE_THAN_DUE');
    ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/discard`, { comment: 'Paid by cheque instead' }));
  });

  it('retry returns the first voucher', async () => {
    const body = { date: '2026-12-21', cashBankAccountId: w.A['1110'], bills: [{ kind: 'ra_bill', id: one.id, amountPaise: 200_000 }], requestId: randomUUID() };
    const first = ok(await go(w.accountant, 'POST', `/api/parties/${kishan}/pay-bills`, body), 201);
    const again = ok(await go(w.accountant, 'POST', `/api/parties/${kishan}/pay-bills`, body), 200);
    expect(again.id).toBe(first.id);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${first.id}/discard`, { comment: 'Test over' }));
  });

  it('a changed retry is refused', async () => {
    const body = { date: '2026-12-21', cashBankAccountId: w.A['1110'], bills: [{ kind: 'ra_bill', id: one.id, amountPaise: 200_000 }], requestId: randomUUID() };
    const first = ok(await go(w.accountant, 'POST', `/api/parties/${kishan}/pay-bills`, body), 201);
    const res = refused(await go(w.accountant, 'POST', `/api/parties/${kishan}/pay-bills`, { ...body, bills: [{ ...body.bills[0], amountPaise: 300_000 }] }), 409, 'PAY_BILLS_REQUEST_CHANGED');
    expect(res.message).toBe(CONFLICT_MESSAGES.PAY_BILLS_REQUEST_CHANGED);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${first.id}/discard`, { comment: 'Test over' }));
  });

  it('review M-4: one request id sent for two parties at once gets 409 for the second, not 500', async () => {
    const vb = await postedBill(w, w.vendorId, 'VND-7', '2026-12-13', 300_000, w.projectId);
    const requestId = randomUUID();
    const body = (bills: unknown[]) => ({ date: '2026-12-21', cashBankAccountId: w.A['1110'], bills, requestId });
    const [a, b] = await Promise.all([
      go(w.accountant, 'POST', `/api/parties/${kishan}/pay-bills`, body([{ kind: 'ra_bill', id: one.id, amountPaise: 100_000 }])),
      go(w.accountant, 'POST', `/api/parties/${w.vendorId}/pay-bills`, body([{ kind: 'purchase_bill', id: vb, amountPaise: 100_000 }])),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    const lost = a.statusCode === 409 ? a : b;
    expect(JSON.parse(lost.body).code).toBe('PAY_BILLS_REQUEST_CHANGED');
    const won = JSON.parse((a.statusCode === 201 ? a : b).body);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${won.id}/discard`, { comment: 'Test over' }));
  });

  it('a manager gets 403', async () => {
    expect((await pay(w.manager, [{ kind: 'ra_bill', id: one.id, amountPaise: 100 }])).statusCode).toBe(403);
    expect((await pay(w.supervisor, [{ kind: 'ra_bill', id: one.id, amountPaise: 100 }])).statusCode).toBe(403);
  });

  it('the guard re-checks each bill when the voucher is sent and approved', async () => {
    const v = ok(await pay(w.accountant, [{ kind: 'ra_bill', id: one.id, amountPaise: one.netPaise }]), 201);
    await attachReceipt(w, v.id);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/vouchers/${v.id}/verify`, {}));
    // Meanwhile a payment on account is posted; oldest first it settles ₹5,000 of this bill,
    // so approving the full amount would pay the bill twice.
    await postedPayment(w, kishan, '2026-12-22', 500_000, { projectId: w.projectId });
    const res = refused(await go(w.owner, 'POST', `/api/vouchers/${v.id}/approve`, {}), 422, 'PAY_MORE_THAN_DUE');
    expect(res.message).toBe(ERROR_MESSAGES.PAY_BILL_MORE_THAN_DUE(one.docNo, '₹6,280'));
  });
});
