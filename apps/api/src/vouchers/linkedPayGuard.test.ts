import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';
import { postedBill } from '../bills/testing.js';

// Pass 9 review M-1: a payment voucher made from a bill's or a work order's Pay keeps to what is
// due. Editing it above that is refused when it is sent for approval and again at approval.
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => call(w.app, u, method, url, body);
async function raise(voucherId: string, line: { accountId: string; partyId: string }, amount: number) {
  const v = ok(await go(w.accountant, 'GET', `/api/vouchers/${voucherId}`));
  const cash = v.lines.find((l: { creditPaise: number }) => l.creditPaise > 0);
  return go(w.accountant, 'PATCH', `/api/vouchers/${voucherId}`, {
    lines: [
      { accountId: line.accountId, partyId: line.partyId, projectId: w.projectId, debitPaise: amount },
      { accountId: cash.accountId, creditPaise: amount },
    ],
  });
}

beforeAll(async () => {
  w = await billWorld();
  w.A['1140'] = (await systemAccount(w.db, '1140')).id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('a Pay advance voucher edited above the agreed advance', () => {
  it('is refused at submit', async () => {
    const verma = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
    const card = ok(await go(w.accountant, 'POST', '/api/rate-cards', {
      contractorId: verma, title: 'Fictional rates', validFrom: '2026-11-01',
      items: [{ description: 'Fictional RCC labour', uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0 }],
    }), 201);
    const wo = ok(await go(w.accountant, 'POST', '/api/work-orders', {
      contractorId: verma, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Fictional RCC frame', woDate: '2026-12-01',
      retentionBps: 500, advancePaise: 1_000_000, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0].id, qty: '100' }],
    }), 201);
    for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await go(u, 'POST', `/api/work-orders/${wo.id}/${a}`, {}));
    const v = ok(await go(w.accountant, 'POST', `/api/work-orders/${wo.id}/pay-advance`, { date: '2026-12-10', cashBankAccountId: w.A['1110'] }), 201);
    ok(await raise(v.id, { accountId: w.A['1140']!, partyId: verma }, 9_000_000));
    await attachReceipt(w, v.id);
    const res = ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}), 422);
    expect(res).toMatchObject({ code: 'PAY_MORE_THAN_DUE', message: ERROR_MESSAGES.ADVANCE_MORE_THAN_DUE('₹10,000') });
    // Back to the agreed figure, it goes through.
    ok(await raise(v.id, { accountId: w.A['1140']!, partyId: verma }, 1_000_000));
    ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}));
  });
});

describe('a bill Pay voucher edited above what is due', () => {
  it('is refused at submit and at approval', async () => {
    const [{ id: vendor }] = (await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional Sharma Traders' }).returning({ id: parties.id })) as [{ id: string }];
    const bill = await postedBill(w, vendor, 'FST-1', '2026-12-01', 500_000);
    const v = ok(await go(w.accountant, 'POST', `/api/purchase-bills/${bill}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] }), 201);
    ok(await raise(v.id, { accountId: w.A['2110']!, partyId: vendor }, 900_000));
    await attachReceipt(w, v.id);
    const res = ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}), 422);
    expect(res).toMatchObject({ code: 'PAY_MORE_THAN_DUE', message: ERROR_MESSAGES.PAY_MORE_THAN_DUE('₹5,000') });
    ok(await raise(v.id, { accountId: w.A['2110']!, partyId: vendor }, 500_000));
    ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/vouchers/${v.id}/verify`, {}));
    // Meanwhile another payment of the bill is posted: approval sees that only ₹2,000 is left.
    const { postedPayment } = await import('../bills/testing.js');
    await postedPayment(w, vendor, '2026-12-21', 300_000);
    const late = ok(await go(w.owner, 'POST', `/api/vouchers/${v.id}/approve`, {}), 422);
    expect(late).toMatchObject({ code: 'PAY_MORE_THAN_DUE', message: ERROR_MESSAGES.PAY_MORE_THAN_DUE('₹2,000') });
  });
});
