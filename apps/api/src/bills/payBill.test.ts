import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { postEntry } from '../accounting/posting.js';
import { systemAccount } from '../accounting/accounts.js';
import { raBills, rateCards, workOrders } from '../db/schema/contracts.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { openPayables } from './payables.js';
import { postedBill, postedPayment as pay } from '../test/bills.js';

/** Pass 8, 1.2: pay a bill from its page; paid, part paid or unpaid. */
let w: BillWorld;
const go = (u: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, u, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

let vendor: string;
let bill: string;

beforeAll(async () => {
  w = await billWorld();
  [{ id: vendor }] = (await w.db.insert(parties).values({ type: 'vendor', name: 'Sharma Traders' }).returning({ id: parties.id })) as [{ id: string }];
  bill = await postedBill(w, vendor, 'ST-54', '2026-12-01', 5_400_000);
  await pay(w, vendor, '2026-12-05', 2_000_000);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('pay a bill from its page', () => {
  let voucherId: string;

  it('part paid bill pays what is left', async () => {
    const p = await ok(await go(w.accountant, 'GET', `/api/purchase-bills/${bill}/payable`));
    expect(p).toEqual({ docPaise: 5_400_000, openPaise: 3_400_000, waitingPaise: 0, payNowPaise: 3_400_000, status: 'part_paid' });
    const v = await ok(await go(w.accountant, 'POST', `/api/purchase-bills/${bill}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'], instrumentRef: 'HDFC0000777' }), 201);
    voucherId = v.id;
    expect(v).toMatchObject({ type: 'payment', status: 'draft', narration: 'Payment against ST-54', instrumentRef: 'HDFC0000777', projectId: w.projectId, amountPaise: 3_400_000 });
    expect(v.lines).toEqual([
      expect.objectContaining({ accountId: w.A['2110'], partyId: vendor, projectId: w.projectId, debitPaise: 3_400_000 }),
      expect.objectContaining({ accountId: w.A['1110'], creditPaise: 3_400_000 }),
    ]);
  });

  it('second pay while the first waits is refused', async () => {
    const p = await ok(await go(w.manager, 'GET', `/api/purchase-bills/${bill}/payable`));
    expect(p).toMatchObject({ openPaise: 3_400_000, waitingPaise: 3_400_000, payNowPaise: 0, status: 'part_paid' });
    const res = await ok(await go(w.accountant, 'POST', `/api/purchase-bills/${bill}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] }), 409);
    expect(res).toMatchObject({ code: 'NOTHING_LEFT_TO_PAY', message: ERROR_MESSAGES.NOTHING_LEFT_TO_PAY });
  });

  it('more than due is refused', async () => {
    await ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/discard`));
    const res = await ok(await go(w.accountant, 'POST', `/api/purchase-bills/${bill}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'], amountPaise: 4_000_000 }), 422);
    expect(res).toMatchObject({ code: 'PAY_MORE_THAN_DUE', message: ERROR_MESSAGES.PAY_MORE_THAN_DUE('₹34,000') });
    const part = await ok(await go(w.accountant, 'POST', `/api/purchase-bills/${bill}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'], amountPaise: 1_000_000 }), 201);
    expect(part.amountPaise).toBe(1_000_000);
    expect((await ok(await go(w.accountant, 'GET', `/api/purchase-bills/${bill}/payable`))).payNowPaise).toBe(2_400_000);
  });

  it('a paid bill says paid, and an unpaid one unpaid', async () => {
    const other = await postedBill(w, vendor, 'ST-60', '2026-12-10', 100_000);
    expect(await ok(await go(w.accountant, 'GET', `/api/purchase-bills/${other}/payable`))).toMatchObject({ status: 'unpaid', openPaise: 100_000 });
    const [{ id: paidParty }] = (await w.db.insert(parties).values({ type: 'vendor', name: 'Paid Up Traders' }).returning({ id: parties.id })) as [{ id: string }];
    const paid = await postedBill(w, paidParty, 'PU-1', '2026-12-01', 50_000);
    await pay(w, paidParty, '2026-12-02', 50_000);
    expect(await ok(await go(w.accountant, 'GET', `/api/purchase-bills/${paid}/payable`))).toEqual({ docPaise: 50_000, openPaise: 0, waitingPaise: 0, payNowPaise: 0, status: 'paid' });
    expect((await go(w.accountant, 'POST', `/api/purchase-bills/${paid}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] })).json().code).toBe('NOTHING_LEFT_TO_PAY');
    const list = await ok(await go(w.accountant, 'GET', '/api/purchase-bills'));
    expect(list.find((b: { id: string }) => b.id === paid).payStatus).toEqual({ status: 'paid', openPaise: 0 });
    expect(list.find((b: { id: string }) => b.id === other).payStatus).toEqual({ status: 'unpaid', openPaise: 100_000 });
  });

  it("RA bills share the contractor's balance", async () => {
    const [{ id: contractor }] = (await w.db.insert(parties).values({ type: 'contractor', name: 'Mohan Masonry' }).returning({ id: parties.id })) as [{ id: string }];
    const [card] = await w.db.insert(rateCards).values({ contractorId: contractor, title: 'Rates', validFrom: '2026-11-01', createdBy: w.owner.id }).returning({ id: rateCards.id });
    const [wo] = await w.db.insert(workOrders).values({
      docNo: 'WO/TEST/1', contractorId: contractor, projectId: w.projectId, rateCardId: card!.id, contractModel: 'labour_only', title: 'Brickwork',
      woDate: '2026-11-01', retentionBps: 0, valuePaise: 50_000_000, status: 'posted', createdBy: w.owner.id,
    }).returning({ id: workOrders.id });
    const entry = await w.db.transaction(async (tx) => postEntry(tx, {
      date: '2026-12-01', narration: 'RA 1', sourceType: 'ra_bill', sourceId: randomUUID(), prefix: 'JV',
      lines: [
        { accountId: (await systemAccount(tx, '5300')).id, projectId: w.projectId, debitPaise: 16_200_000 },
        { accountId: w.A['2110']!, partyId: contractor, projectId: w.projectId, creditPaise: 16_200_000 },
      ],
    }, { id: w.owner.id, role: 'owner' }));
    const [ra] = await w.db.insert(raBills).values({
      workOrderId: wo!.id, contractorId: contractor, projectId: w.projectId, raSeq: 1, billDate: '2026-12-01', postingDate: '2026-12-01', fy: '2026-27', placeOfSupply: '23', interState: false, gstRegistered: false,
      retentionBps: 0, previousGrossPaise: 0, grossPaise: 16_200_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 16_200_000,
      retentionPaise: 0, tdsPaise: 0, advanceRecoveryPaise: 0, deductionsPaise: 0, netPayablePaise: 16_200_000,
      status: 'posted', docNo: 'RA/26-27/00001', journalEntryId: entry.entryId, createdBy: w.owner.id,
    }).returning({ id: raBills.id });
    const pb = await postedBill(w, contractor, 'MM-9', '2026-12-05', 1_000_000);
    await pay(w, contractor, '2026-12-06', 1_000_000);
    const open = await openPayables(w.db, { partyId: contractor });
    expect(open.reduce((s, o) => s + o.outstandingPaise, 0)).toBe(16_200_000);
    expect(open.map((o) => [o.kind, o.id, o.outstandingPaise])).toEqual([
      ['ra_bill', ra!.id, 15_200_000],
      ['purchase_bill', pb, 1_000_000],
    ]);
    const asOf = await openPayables(w.db, { partyId: contractor, asOf: '2026-12-05' });
    expect(asOf.reduce((s, o) => s + o.outstandingPaise, 0)).toBe(17_200_000);
  });

  it('supervisor cannot pay', async () => {
    expect((await go(w.supervisor, 'POST', `/api/purchase-bills/${bill}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] })).statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', `/api/purchase-bills/${bill}/payable`)).statusCode).toBe(403);
    expect((await go(w.manager, 'POST', `/api/purchase-bills/${bill}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] })).statusCode).toBe(403);
  });
});
