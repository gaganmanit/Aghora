import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 10, 1.11 (research U5): the bank reconciliation statement as a CSV for the CA.
let w: VoucherWorld;
let bank: string;
const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

const STATEMENT = `Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
01/12/26,NEFT CR-N123456789-MR VERMA,N123456789,01/12/26,,"5,00,000.00","5,00,000.00"
05/12/26,SMS CHARGES QTR,,05/12/26,17.70,,"4,99,982.30"
`;
const HDFC = { date: 'Date', description: 'Narration', ref: 'Chq./Ref.No.', withdrawal: 'Withdrawal Amt.', deposit: 'Deposit Amt.', balance: 'Closing Balance', dateFormat: 'DD/MM/YY' };

async function voucher(type: 'payment' | 'receipt', date: string, amount: number, narration: string) {
  const lines =
    type === 'payment'
      ? [{ accountId: w.A['2110'], partyId: w.vendorId, debitPaise: amount }, { accountId: bank, creditPaise: amount }]
      : [{ accountId: bank, debitPaise: amount }, { accountId: w.A['1130'], partyId: w.clientId, creditPaise: amount }];
  const v = await ok(await go(w.accountant, 'POST', '/api/vouchers', { type, date, narration, lines }), 201);
  await attachReceipt(w, v.id);
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/vouchers/${v.id}/${a}`));
}

beforeAll(async () => {
  w = await voucherWorld();
  const groups = await ok(await go(w.owner, 'GET', '/api/accounts'));
  const parent = groups.find((a: { code: string }) => a.code === '1120').id;
  bank = (await ok(await go(w.owner, 'POST', '/api/accounts', { code: '1121', name: 'HDFC Current A/c', parentId: parent, isCashBank: true }), 201)).id;
  await voucher('receipt', '2026-12-01', 50_000_000, 'Advance from Mr Verma, NEFT N123456789');
  await voucher('payment', '2026-12-04', 11_800_000, 'Cement bill, cheque 000041');
  await ok(await go(w.accountant, 'POST', '/api/bank/statements', { accountId: bank, content: STATEMENT, mapping: HDFC, fileName: 'dec.csv' }), 201);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('bank reconciliation CSV', () => {
  it('CSV has both balances and the open items', async () => {
    const res = await go(w.accountant, 'GET', `/api/bank/reconciliation?accountId=${bank}&asOf=2026-12-07&format=csv`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toContain('bank-reconciliation-1121-2026-12-07.csv');
    const lines = res.body.split('\r\n');
    expect(lines[0]).toBe('section,date,entry,particulars,amount');
    // Books: 5,00,000 in less 1,18,000 out. The cheque has not cleared; the bank charged ₹17.70.
    expect(lines).toContain('Balance as per books,2026-12-07,,HDFC Current A/c,382000.00');
    expect(lines.some((l) => l.startsWith('Payments not yet in the bank,2026-12-04,') && l.endsWith(',118000.00'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Bank debits not in the books,2026-12-05,') && l.includes('SMS CHARGES QTR') && l.endsWith(',17.70'))).toBe(true);
    expect(lines).toContain('Balance as per bank (worked out),2026-12-07,,,499982.30');
    expect(lines).toContain('Balance as per bank statement,2026-12-05,,,499982.30');
    expect(lines).toContain('Difference,,,,0.00');
    expect((await go(w.supervisor, 'GET', `/api/bank/reconciliation?accountId=${bank}&asOf=2026-12-07&format=csv`)).statusCode).toBe(403);
  });
});
