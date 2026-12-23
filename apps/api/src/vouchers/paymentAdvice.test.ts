import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postedBill } from '../bills/testing.js';
import { accounts } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 9, 1.9: the payment advice tells the supplier which bills a payment settles. */
let w: BillWorld;
let bank: string;
let supplier: string;
const go = (u: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, u, method, url, payload);
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};

async function postedVoucher(lines: unknown[], date: string, instrumentRef?: string) {
  const v = ok(await go(w.accountant, 'POST', '/api/vouchers', { type: 'payment', date, narration: 'Payment', ...(instrumentRef ? { instrumentRef } : {}), lines }), 201);
  await attachReceipt(w, v.id);
  for (const [actor, verb] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await go(actor, 'POST', `/api/vouchers/${v.id}/${verb}`, {}));
  return v.id as string;
}

beforeAll(async () => {
  w = await billWorld();
  const banks = await systemAccount(w.db, '1120');
  [{ id: bank }] = (await w.db.insert(accounts).values({ code: '1129', name: 'HDFC Bank (fictional)', kind: 'asset', parentId: banks.id, isCashBank: true }).returning({ id: accounts.id })) as [{ id: string }];
  [{ id: supplier }] = (await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional Aggregates', phone: '9826033344' }).returning({ id: parties.id })) as [{ id: string }];
  await postedBill(w, supplier, 'PB-12', '2026-11-10', 3_000_000);
  await postedBill(w, supplier, 'PB-15', '2026-11-20', 4_000_000);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('payment advice', () => {
  it('names the bills it settles', async () => {
    const id = await postedVoucher(
      [
        { accountId: w.A['2110'], partyId: supplier, debitPaise: 5_400_000 },
        { accountId: bank, creditPaise: 5_400_000 },
      ],
      '2026-12-02',
      'HDFC0000123',
    );
    const advice = ok(await go(w.accountant, 'GET', `/api/vouchers/${id}/payment-advice`));
    expect(advice.phone).toBe('9826033344');
    expect(advice.text).toBe(
      'Paid ₹54,000 on 2 Dec 2026 by bank transfer HDFC0000123. Against: PB-12 ₹30,000, PB-15 ₹24,000 of ₹40,000. Balance with us after this: ₹16,000. – Aghora Buildcon',
    );
    // The office reads it too.
    ok(await go(w.manager, 'GET', `/api/vouchers/${id}/payment-advice`));
  });

  it('labour payment has none', async () => {
    const [{ id: labourer }] = (await w.db.insert(parties).values({ type: 'labour', name: 'Fictional Mason', dailyRatePaise: 80_000 }).returning({ id: parties.id })) as [{ id: string }];
    const wagesAccount = await systemAccount(w.db, '2120');
    const id = await postedVoucher(
      [
        { accountId: wagesAccount.id, partyId: labourer, debitPaise: 500_000 },
        { accountId: w.A['1110'], creditPaise: 500_000 },
      ],
      '2026-12-03',
    );
    expect(ok(await go(w.accountant, 'GET', `/api/vouchers/${id}/payment-advice`), 404).code).toBe('NO_PAYMENT_ADVICE');
  });
});

/** Review M-4: two payments to one party on one day each name the bills they settled. */
describe('two payments on the same day', () => {
  let other: string;
  beforeAll(async () => {
    [{ id: other }] = (await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional Sand Co', phone: '9826033355' }).returning({ id: parties.id })) as [{ id: string }];
    await postedBill(w, other, 'SB-12', '2026-11-10', 3_000_000);
    await postedBill(w, other, 'SB-15', '2026-11-20', 4_000_000);
  });

  it('the first clears the older bill, the second goes to the newer one', async () => {
    const pay = (paise: number) =>
      postedVoucher([{ accountId: w.A['2110'], partyId: other, debitPaise: paise }, { accountId: bank, creditPaise: paise }], '2026-12-05', `UTR${paise}`);
    const p1 = await pay(3_000_000);
    const p2 = await pay(2_000_000);
    const a1 = ok(await go(w.accountant, 'GET', `/api/vouchers/${p1}/payment-advice`));
    expect(a1.text).toContain('Against: SB-12 ₹30,000. Balance with us after this: ₹40,000.');
    const a2 = ok(await go(w.accountant, 'GET', `/api/vouchers/${p2}/payment-advice`));
    expect(a2.text).toContain('Against: SB-15 ₹20,000 of ₹40,000. Balance with us after this: ₹20,000.');
  });
});
