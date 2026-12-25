import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, type BillWorld } from '../test/fixtures.js';
import { finalAccount } from './finalAccount.js';
import { signedBooking } from './signedBookingFixture.js';

/**
 * Pass 11 review I-2: the client's final account counts money received before the ERP (the
 * opening's client stages and advances), as the booking's own money does. Names are fictional.
 */

const today = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

let w: BillWorld;
let bookingId: string;

beforeAll(async () => {
  w = await billWorld();
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  const booking = await signedBooking(w);
  bookingId = booking.id;
  const detail = ok(await call(w.app, w.owner, 'GET', `/api/bookings/${booking.id}`));
  const [proof] = await w.db
    .insert(dmsDocuments)
    .values({ title: 'Old receipt R-17 (fictional)', category: 'client', partyId: w.gstClientId, createdBy: w.owner.id })
    .returning({ id: dmsDocuments.id });
  const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mr B. Verma (fictional)', profitShareBps: 10_000 }), 201);
  const openingId = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: today, requestId: crypto.randomUUID() }), 201).opening.id as string;
  const put = async (section: string, rows: unknown[]) => {
    const now = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
    ok(await call(w.app, w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/${section}`, { rows, expectedRevision: now.opening.updatedAt }));
  };
  const row = (o: { kind: 'stage' | 'advance'; demanded: number; received: number; docNo: string }) => ({
    partyId: w.gstClientId,
    projectId: booking.projectId,
    debitPaise: o.kind === 'stage' ? o.demanded - o.received : 0,
    creditPaise: o.kind === 'advance' ? o.received : 0,
    docNo: o.docNo,
    docDate: '2026-11-15',
    ref: { bookingId: booking.id, stageId: o.kind === 'stage' ? detail.stages[0].id : null, kind: o.kind, demandedPaise: o.demanded, receivedPaise: o.received, proofDocumentId: proof!.id },
  });
  // Before the ERP: the advance stage of ₹1,70,000 demanded and ₹1,20,000 of it received, and a ₹30,000 token.
  await put('client_stages', [
    row({ kind: 'stage', demanded: 17_000_000, received: 12_000_000, docNo: 'D-1' }),
    row({ kind: 'advance', demanded: 0, received: 3_000_000, docNo: 'T-3' }),
  ]);
  // The ₹1,50,000 received is in the cash; the partner's capital balances it.
  await put('cash_bank', [{ accountId: w.A['1110'], debitPaise: 15_000_000 }]);
  await put('partners', [{ partyId: partner.id, creditPaise: 17_000_000, ref: { ledger: 'capital' } }]);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/opening-balances/${openingId}/${action}`));
  }
  // After go-live, ₹50,000 through a receipt voucher.
  const { voucherId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${booking.id}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w.A['1110'], amountPaise: 5_000_000 }), 201);
  await attachReceipt(w, voucherId);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/vouchers/${voucherId}/${action}`));
  }
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe("the final account and money before the ERP (review I-2)", () => {
  it('received includes the stage money and the token taken before the ERP', async () => {
    const fa = await finalAccount(w.db, bookingId);
    expect(fa.current).toMatchObject({ receivedPaise: 20_000_000, receivedBeforeErpPaise: 15_000_000 });
    expect(fa.current.beforeErpOpeningNo).toMatch(/^OB\//);
    expect(fa.current.balancePaise).toBe(fa.current.totalPaise - 20_000_000);
  });

  it('agrees with the booking page', async () => {
    const b = ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${bookingId}`));
    const fa = ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${bookingId}/final-account`));
    expect(fa.current.receivedPaise).toBe(b.money.collectedPaise);
  });

  it('the signed figures keep it', async () => {
    const [doc] = await w.db
      .insert(dmsDocuments)
      .values({ title: 'Signed final account (fictional)', category: 'project', projectId: (await finalAccountProject()), createdBy: w.owner.id })
      .returning({ id: dmsDocuments.id });
    ok(await call(w.app, w.accountant, 'PUT', `/api/bookings/${bookingId}/final-account`, { floors: [{ name: 'Ground floor', areaSqft: '1000' }], ratePaise: 170_000 }));
    const signed = ok(await call(w.app, w.owner, 'POST', `/api/bookings/${bookingId}/final-account/sign`, { signedDocumentId: doc!.id, signedOn: today }));
    expect(signed.snapshot).toMatchObject({ receivedPaise: 20_000_000, receivedBeforeErpPaise: 15_000_000 });
  });
});

async function finalAccountProject(): Promise<string> {
  const { bookings } = await import('../db/schema/sales.js');
  const [b] = await w.db.select({ projectId: bookings.projectId }).from(bookings).where(eq(bookings.id, bookingId));
  return b!.projectId;
}
