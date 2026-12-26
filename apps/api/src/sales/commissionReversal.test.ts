import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { bookings, channelPartners, commissions } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { accrueCommission } from './commissions.js';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';

const ok = (r: Awaited<ReturnType<typeof call>>, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
async function world(run: (w: BillWorld) => Promise<void>) {
  const w = await billWorld();
  try { await run(w); } finally { await w.ctx.close(); }
}

/** Seed synthetic eligible records to isolate the financial lifecycle from agreement evidence. */
async function approved(w: BillWorld) {
  const today = todayIst();
  const [partner] = await w.db.insert(channelPartners).values({
    name: 'Fictional cancellation partner', phone: '9800043210', pan: 'ABCDE1234F',
    commissionBps: 100, status: 'posted', kycVerifiedAt: new Date(), kycVerifiedBy: w.manager.id,
    createdBy: w.accountant.id,
  }).returning();
  const [booking] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FICTIONAL/' + randomUUID(), kind: 'turnkey', projectId: w.projectId,
    clientPartyId: w.gstClientId, channelPartnerId: partner!.id, bookingDate: today,
    agreementDate: today, agreementValuePaise: 10000000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  await w.db.transaction((tx) => accrueCommission(tx, {
    id: booking!.id, channelPartnerId: partner!.id, agreementValuePaise: 10000000, eligible: true,
  }));
  const [c] = await w.db.select().from(commissions).where(eq(commissions.bookingId, booking!.id));
  const posted = ok(await call(w.app, w.owner, 'POST', `/api/commissions/${c!.id}/approve`, { date: today }));
  expect(posted).toMatchObject({ status: 'approved', amountPaise: 100000, tdsPaise: 2000, netPaise: 98000 });
  const [payee] = await w.db.select().from(channelPartners).where(eq(channelPartners.id, partner!.id));
  return { booking: booking!, commission: posted, partyId: payee!.partyId! };
}
const row = async (w: BillWorld, id: string) => (await w.db.select().from(commissions).where(eq(commissions.id, id)))[0]!;
const listed = async (w: BillWorld, id: string) => {
  const rows = ok(await call(w.app, w.accountant, 'GET', '/api/commissions')) as Array<{ id: string; status: string; voucherId: string | null }>;
  return rows.find((r) => r.id === id)!;
};
async function accounting(w: BillWorld, partyId: string) {
  const amounts = await w.db.select({ key: accounts.systemKey,
    net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number),
  }).from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(sql`(${accounts.systemKey} in ('2400', '2140') and ${journalLines.partyId} = ${partyId})
      or (${accounts.systemKey} = '5710' and ${journalLines.projectId} = ${w.projectId})`)
    .groupBy(accounts.systemKey);
  const amount = (key: string) => amounts.find((r) => r.key === key)?.net ?? 0;
  return { payablePaise: -amount('2400') || 0, brokeragePaise: amount('5710'), tdsPaise: -amount('2140') || 0 };
}
async function pay(w: BillWorld, id: string) {
  const result = ok(await call(w.app, w.accountant, 'POST', `/api/commissions/${id}/pay`, { date: todayIst(), cashBankAccountId: w.A['1110'] }), 201);
  ok(await upload(w.app, w.accountant, { docType: 'voucher', docId: result.voucherId }, { filename: 'fictional.jpg', content: SAMPLE.jpeg }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, actor, 'POST', `/api/vouchers/${result.voucherId}/${action}`, {}));
  }
  return result.voucherId as string;
}
async function reversePayment(w: BillWorld, voucherId: string) {
  const before = (await w.db.select().from(vouchers).where(eq(vouchers.id, voucherId)))[0]!;
  ok(await call(w.app, w.owner, 'POST', `/api/vouchers/${voucherId}/cancel`, { date: todayIst(), comment: 'Fictional failed transfer' }));
  const reversals = await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, before.journalEntryId!));
  expect(reversals).toHaveLength(1);
  return reversals[0]!;
}
const cancelBooking = (w: BillWorld, id: string) => call(w.app, w.owner, 'POST', `/api/bookings/${id}/cancel`, { reason: 'Fictional cancellation' }).then((r) => ok(r));
async function accrualReversals(w: BillWorld, journalEntryId: string) {
  return w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, journalEntryId));
}

it('allows an active booking to retry a reversed commission payment without creating another accrual', async () => {
  await world(async (w) => {
    const s = await approved(w);
    const first = await pay(w, s.commission.id);
    expect((await listed(w, s.commission.id)).status).toBe('paid');
    expect(await accounting(w, s.partyId)).toEqual({ payablePaise: 0, brokeragePaise: 100000, tdsPaise: 2000 });
    await reversePayment(w, first);
    expect(await listed(w, s.commission.id)).toMatchObject({ status: 'approved', voucherId: null });
    expect(await accounting(w, s.partyId)).toEqual({ payablePaise: 98000, brokeragePaise: 100000, tdsPaise: 2000 });
    const second = await pay(w, s.commission.id);
    expect(second).not.toBe(first);
    expect((await listed(w, s.commission.id)).status).toBe('paid');
    expect(await accounting(w, s.partyId)).toEqual({ payablePaise: 0, brokeragePaise: 100000, tdsPaise: 2000 });
    expect(await accrualReversals(w, s.commission.journalEntryId)).toEqual([]);
    const accruals = await w.db.select().from(journalEntries).where(and(eq(journalEntries.sourceType, 'commission'), eq(journalEntries.sourceId, s.commission.id)));
    expect(accruals).toHaveLength(1);
  });
});

it('reverses an approved unpaid commission liability when its booking is cancelled', async () => {
  await world(async (w) => {
    const s = await approved(w);
    expect(await accounting(w, s.partyId)).toEqual({ payablePaise: 98000, brokeragePaise: 100000, tdsPaise: 2000 });
    await cancelBooking(w, s.booking.id);
    expect((await row(w, s.commission.id)).status).toBe('cancelled');
    expect(await accrualReversals(w, s.commission.journalEntryId)).toHaveLength(1);
    expect(await accounting(w, s.partyId)).toEqual({ payablePaise: 0, brokeragePaise: 0, tdsPaise: 0 });
  });
});

it('shows that reversing payment after booking cancellation restores a liability that cancellation never reversed', async () => {
  await world(async (w) => {
    const s = await approved(w);
    const voucherId = await pay(w, s.commission.id);
    await listed(w, s.commission.id);
    await cancelBooking(w, s.booking.id);
    expect((await row(w, s.commission.id)).status).toBe('paid');
    expect(await accrualReversals(w, s.commission.journalEntryId)).toEqual([]);
    expect(await accounting(w, s.partyId)).toEqual({ payablePaise: 0, brokeragePaise: 100000, tdsPaise: 2000 });
    await reversePayment(w, voucherId);
    // Physical state remains paid until the existing synchronizer observes the reversal.
    expect((await row(w, s.commission.id)).status).toBe('paid');
    expect(await accounting(w, s.partyId)).toEqual({ payablePaise: 98000, brokeragePaise: 100000, tdsPaise: 2000 });
    expect(await listed(w, s.commission.id)).toMatchObject({ status: 'approved', voucherId: null });
    expect(await accrualReversals(w, s.commission.journalEntryId)).toEqual([]);
    expect((await w.db.select().from(bookings).where(eq(bookings.id, s.booking.id)))[0]!.stage).toBe('cancelled');
  });
});

it('reads the same settlement in every office view without overwriting the original payment link', async () => {
  await world(async (w) => {
    const s = await approved(w);
    const id = s.commission.id;
    const partner = s.booking.channelPartnerId!;
    const voucherId = await pay(w, id);
    const read = async (path: string) => ok(await call(w.app, w.manager, 'GET', '/api/' + path));
    const check = async (paid: boolean) => {
      const totals = { paidPaise: paid ? 98000 : 0, payablePaise: paid ? 0 : 98000 };
      const settlement = { id, status: paid ? 'paid' : 'approved', voucherId: paid ? voucherId : null };
      const before = await row(w, id);
      expect(before.voucherId).toBe(voucherId);
      expect((await read('sales/summary')).commission).toMatchObject(totals);
      const results = await read('commissions?status=' + settlement.status);
      expect(results).toMatchObject([settlement]);
      expect(await read('commissions?status=' + (paid ? 'approved' : 'paid'))).toEqual([]);
      expect(await row(w, id)).toEqual(before);
      expect((await read('bookings/' + s.booking.id)).commission).toMatchObject(settlement);
      expect(await row(w, id)).toEqual(before);
      expect(await read('channel-partners')).toEqual(expect.arrayContaining([expect.objectContaining({ id: partner, ...totals })]));
      expect(await row(w, id)).toEqual(before);
      expect((await read('channel-partners/' + partner)).commissions).toMatchObject([settlement]);
      expect(await row(w, id)).toEqual(before);
      if (!paid) {
        expect(results[0]).toMatchObject({ cancelledVoucherId: voucherId, voucherStatus: null, voucherNo: null });
      }
    };
    await check(true);
    await reversePayment(w, voucherId);
    await check(false);
    const retry = await pay(w, id);
    expect(retry).not.toBe(voucherId);
    expect(await listed(w, id)).toMatchObject({ status: 'paid', voucherId: retry, cancelledVoucherId: null });
  });
});

it('requires the cancelled booking to be reviewed before paying again and serializes competing retries', async () => {
  await world(async (w) => {
    const s = await approved(w);
    const id = s.commission.id;
    const voucherId = await pay(w, id);
    await cancelBooking(w, s.booking.id);
    await reversePayment(w, voucherId);
    const original = await row(w, id);
    const expected = { operatorId: w.accountant.id, bookingId: s.booking.id, bookingStage: 'cancelled', netPaise: 98000, cancelledVoucherId: voucherId };
    const attempt = (review?: object) => call(w.app, w.accountant, 'POST', `/api/commissions/${id}/pay`, {
      date: todayIst(), cashBankAccountId: w.A['1110'], expected: review,
    });
    const report = async () => ok(await call(w.app, w.manager, 'GET', '/api/sales/summary')).commission;
    expect(await report()).toMatchObject({ paidPaise: 0, payablePaise: 98000 });
    expect(await listed(w, id)).toMatchObject({ bookingStage: 'cancelled', status: 'approved', cancelledVoucherId: voucherId });
    for (const wrong of [undefined, { bookingStage: 'booked' }, { operatorId: w.owner.id }, { bookingId: randomUUID() },
      { netPaise: 98001 }, { cancelledVoucherId: null }, { cancelledVoucherId: randomUUID() }]) {
      const denied = await attempt(wrong && { ...expected, ...wrong });
      expect(ok(denied, 409).code).toBe('COMMISSION_CHANGED');
      expect(await row(w, id)).toEqual(original);
    }
    const results = await Promise.all([attempt(expected), attempt(expected)]);
    expect(results.map(r => r.statusCode).sort()).toEqual([201, 409]);
    expect(results.find(r => r.statusCode === 409)!.json().code).toBe('PAYMENT_IN_PROGRESS');
    expect((await row(w, id)).voucherId).toBe(results.find(r => r.statusCode === 201)!.json().voucherId);
    expect(await report()).toMatchObject({ paidPaise: 0, payablePaise: 98000 });
    expect(await accounting(w, s.partyId)).toEqual({ payablePaise: 98000, brokeragePaise: 100000, tdsPaise: 2000 });
  });
});
