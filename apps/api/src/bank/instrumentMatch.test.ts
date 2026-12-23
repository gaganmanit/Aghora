import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** Pass 8, 1.1: the cheque or UTR number on a voucher is a strong hint for bank auto-match. */
let w: VoucherWorld;
let bank: string;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const HDFC = { date: 'Date', description: 'Narration', ref: 'Chq./Ref.No.', withdrawal: 'Withdrawal Amt.', deposit: 'Deposit Amt.', balance: 'Closing Balance', dateFormat: 'DD/MM/YY' };

async function payment(date: string, amount: number, instrumentRef?: string) {
  const lines = [{ accountId: w.A['2110'], partyId: w.vendorId, debitPaise: amount }, { accountId: bank, creditPaise: amount }];
  const v = await ok(await go(w.accountant, 'POST', '/api/vouchers', { type: 'payment', date, narration: 'Cement supplier', lines, ...(instrumentRef ? { instrumentRef } : {}) }), 201);
  await attachReceipt(w, v.id);
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/vouchers/${v.id}/${a}`));
  return v;
}

beforeAll(async () => {
  w = await voucherWorld();
  const groups = await ok(await go(w.owner, 'GET', '/api/accounts'));
  const parent = groups.find((a: { code: string }) => a.code === '1120').id;
  bank = (await ok(await go(w.owner, 'POST', '/api/accounts', { code: '1121', name: 'HDFC Current A/c', parentId: parent, isCashBank: true }), 201)).id;
});
afterAll(async () => {
  await w.ctx.close();
});

describe('cheque or UTR number on vouchers', () => {
  it('UTR on the voucher beats the closer date', async () => {
    const a = await payment('2026-12-10', 5_000_000, ' hdfc-0000123 ');
    expect(a.instrumentRef).toBe('hdfc-0000123');
    await payment('2026-12-11', 5_000_000);
    const csv = `Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
11/12/26,NEFT DR-SHREE CEMENT,HDFC0000123,11/12/26,"50,000.00",,"0.00"
`;
    await ok(await go(w.accountant, 'POST', '/api/bank/statements', { accountId: bank, content: csv, mapping: HDFC }), 201);
    const books = await ok(await go(w.accountant, 'GET', `/api/bank/book-lines?accountId=${bank}`));
    const aLine = books.find((b: { sourceId: string }) => b.sourceId === a.id);
    expect(aLine.instrumentRef).toBe('hdfc-0000123');
    expect(await ok(await go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank, dateWindowDays: 7 }))).toMatchObject({ matched: 1, ambiguous: 0 });
    const [line] = await ok(await go(w.accountant, 'GET', `/api/bank/lines?accountId=${bank}`));
    expect(line.journalLineId).toBe(aLine.journalLineId);
  });

  it('a cheque number matches with leading zeros on the statement (M-13)', async () => {
    const a = await payment('2026-12-20', 7_000_000, '123456');
    await payment('2026-12-21', 7_000_000);
    const csv = `Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
21/12/26,CHQ PAID-SHREE CEMENT,CHQ 0123456,21/12/26,"70,000.00",,"0.00"
`;
    await ok(await go(w.accountant, 'POST', '/api/bank/statements', { accountId: bank, content: csv, mapping: HDFC }), 201);
    const books = await ok(await go(w.accountant, 'GET', `/api/bank/book-lines?accountId=${bank}`));
    const aLine = books.find((b: { sourceId: string }) => b.sourceId === a.id);
    expect(await ok(await go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank, dateWindowDays: 7 }))).toMatchObject({ matched: 1, ambiguous: 0 });
    const lines = await ok(await go(w.accountant, 'GET', `/api/bank/lines?accountId=${bank}`));
    expect(lines.find((l: { ref: string | null }) => l.ref === 'CHQ 0123456').journalLineId).toBe(aLine.journalLineId);
  });

  it('journal refuses an instrument', async () => {
    const res = await go(w.accountant, 'POST', '/api/vouchers', {
      type: 'journal',
      date: '2026-12-10',
      narration: 'Reclass',
      instrumentRef: 'HDFC0000123',
      lines: [{ accountId: w.A['5800'], projectId: w.projectId, debitPaise: 100 }, { accountId: w.A['5850'], creditPaise: 100 }],
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'INSTRUMENT_NOT_FOR_JOURNAL', message: ERROR_MESSAGES.INSTRUMENT_NOT_FOR_JOURNAL });
  });

  it('a draft can be given the number later, and a patch to journal with one is refused', async () => {
    const v = await ok(await go(w.accountant, 'POST', '/api/vouchers', {
      type: 'receipt', date: '2026-12-12', narration: 'Client advance',
      lines: [{ accountId: bank, debitPaise: 1_000 }, { accountId: w.A['1130'], partyId: w.clientId, creditPaise: 1_000 }],
    }), 201);
    expect(v.instrumentRef).toBeNull();
    const patched = await ok(await go(w.accountant, 'PATCH', `/api/vouchers/${v.id}`, { instrumentRef: 'SBIN526351234567' }));
    expect(patched.instrumentRef).toBe('SBIN526351234567');
    const cleared = await ok(await go(w.accountant, 'PATCH', `/api/vouchers/${v.id}`, { instrumentRef: null }));
    expect(cleared.instrumentRef).toBeNull();
    expect((await go(w.accountant, 'POST', '/api/vouchers', { type: 'payment', date: '2026-12-12', narration: 'x', instrumentRef: 'x'.repeat(41), lines: [] })).statusCode).toBe(400);
  });
});
