import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { postedBill } from '../test/bills.js';

/**
 * Review M-1: an ordinary payment voucher for a party shows what is already waiting for that party
 * (a Pay draft from a bill, say), so the same bill is not paid twice.
 * Review M-2: a bill with a Pay draft waiting cannot be cancelled until that draft is gone.
 */
let w: BillWorld;
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
let billId: string;
let payDraft: string;

beforeAll(async () => {
  w = await billWorld();
  billId = await postedBill(w, w.contractorId, 'ST-54', '2026-12-01', 3_400_000);
  payDraft = ok(await go(w.accountant, 'POST', `/api/purchase-bills/${billId}/pay`, { date: '2026-12-10', cashBankAccountId: w.A['1110'] }), 201).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('payments waiting for a party (M-1)', () => {
  it('reads what is waiting, leaving out the voucher being edited', async () => {
    expect(ok(await go(w.accountant, 'GET', `/api/parties/${w.contractorId}/payments-waiting`))).toEqual({ waitingPaise: 3_400_000 });
    expect(ok(await go(w.accountant, 'GET', `/api/parties/${w.contractorId}/payments-waiting?exclude=${payDraft}`))).toEqual({ waitingPaise: 0 });
    expect((await go(w.supervisor, 'GET', `/api/parties/${w.contractorId}/payments-waiting`)).statusCode).toBe(403);
  });

  it('the Pay draft is linked to its bill', async () => {
    expect(ok(await go(w.accountant, 'GET', `/api/vouchers/${payDraft}`))).toMatchObject({ payableKind: 'purchase_bill', payableId: billId });
  });
});

describe('cancelling a bill with a payment waiting (M-2)', () => {
  it('is refused while the Pay draft waits, and allowed once it is discarded', async () => {
    const refused = await go(w.owner, 'POST', `/api/purchase-bills/${billId}/cancel`, { comment: 'Wrong supplier' });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'BILL_PAYMENT_WAITING', message: ERROR_MESSAGES.BILL_PAYMENT_WAITING });
    ok(await go(w.accountant, 'POST', `/api/vouchers/${payDraft}/discard`, {}));
    ok(await go(w.owner, 'POST', `/api/purchase-bills/${billId}/cancel`, { comment: 'Wrong supplier' }));
  });
});
