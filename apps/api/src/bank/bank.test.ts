import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;
let bank: string;
const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

const STATEMENT = `HDFC BANK Ltd.  Statement of account
Account No :,50200012345678

Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
01/12/26,NEFT CR-N123456789-MR VERMA,N123456789,01/12/26,,"5,00,000.00","5,00,000.00"
03/12/26,CHQ PAID-MICR CTS-SHREE CEMENT,000041,03/12/26,"1,18,000.00",,"3,82,000.00"
05/12/26,SMS CHARGES QTR,,05/12/26,17.70,,"3,81,982.30"
07/12/26,CREDIT INTEREST,,07/12/26,,250.00,"3,82,232.30"
`;
const HDFC = { date: 'Date', description: 'Narration', ref: 'Chq./Ref.No.', withdrawal: 'Withdrawal Amt.', deposit: 'Deposit Amt.', balance: 'Closing Balance', dateFormat: 'DD/MM/YY' };

async function voucher(type: 'payment' | 'receipt', date: string, amount: number, narration: string) {
  const lines =
    type === 'payment'
      ? [{ accountId: w.A['2110'], partyId: w.vendorId, debitPaise: amount }, { accountId: bank, creditPaise: amount }]
      : [{ accountId: bank, debitPaise: amount }, { accountId: w.A['1130'], partyId: w.clientId, creditPaise: amount }];
  const v = await ok(await go(w.accountant, 'POST', '/api/vouchers', { type, date, narration, lines }), 201);
  await post(v.id);
  return v.id as string;
}
async function post(id: string) {
  await attachReceipt(w, id);
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/vouchers/${id}/${a}`));
}
const lines = async () => (await ok(await go(w.accountant, 'GET', `/api/bank/lines?accountId=${bank}`))) as Array<{ id: string; description: string; status: string; matchMethod: string | null; journalLineId: string | null; entryNo: string | null; voucherId: string | null }>;
const line = async (prefix: string) => (await lines()).find((l) => l.description.startsWith(prefix))!;

beforeAll(async () => {
  w = await voucherWorld();
  const groups = await ok(await go(w.owner, 'GET', '/api/accounts'));
  const parent = groups.find((a: { code: string }) => a.code === '1120').id;
  bank = (await ok(await go(w.owner, 'POST', '/api/accounts', { code: '1121', name: 'HDFC Current A/c', parentId: parent, isCashBank: true }), 201)).id;
  await voucher('receipt', '2026-12-01', 50_000_000, 'Advance from Mr Verma, NEFT N123456789');
  await voucher('payment', '2026-12-02', 11_800_000, 'Cement bill, cheque 000041');
  await voucher('payment', '2026-12-06', 5_000_000, 'Steel advance, cheque 000042');
});

afterAll(async () => {
  await w.ctx.close();
});

describe('bank statement import', () => {
  it('lists bank ledgers with the book balance and offers the HDFC, SBI and ICICI presets', async () => {
    const accounts = await ok(await go(w.manager, 'GET', '/api/bank/accounts'));
    expect(accounts).toEqual([expect.objectContaining({ id: bank, code: '1121', bookBalancePaise: 33_200_000, statementLines: 0, unreconciledLines: 0 })]);
    const presets = await ok(await go(w.accountant, 'GET', '/api/bank/presets'));
    expect(presets.map((p: { id: string }) => p.id)).toEqual(['hdfc', 'sbi', 'icici']);
  });

  it('previews the file with the detected layout before anything is saved', async () => {
    const p = await ok(await go(w.accountant, 'POST', '/api/bank/statements/preview', { content: STATEMENT }));
    expect(p).toMatchObject({ preset: 'hdfc', lineCount: 4, errors: [] });
    expect(p.lines[2]).toMatchObject({ date: '2026-12-05', description: 'SMS CHARGES QTR', amountPaise: -1_770 });
    const unknown = await ok(await go(w.accountant, 'POST', '/api/bank/statements/preview', { content: 'When,What,How much\n1/12/26,x,5' }));
    expect(unknown).toMatchObject({ preset: null, mapping: null, headers: ['When', 'What', 'How much'] });
  });

  it('imports with the mapping; an overlapping re-import skips lines already in', async () => {
    const first = await ok(await go(w.accountant, 'POST', '/api/bank/statements', { accountId: bank, content: STATEMENT, mapping: HDFC, fileName: 'dec.csv' }), 201);
    expect(first).toMatchObject({ imported: 4, duplicates: 0, statement: { fromDate: '2026-12-01', toDate: '2026-12-07', closingBalancePaise: 38_223_230 } });
    const extra = `${STATEMENT}09/12/26,NEFT CR-N123456790-MR VERMA,N123456790,09/12/26,,"1,000.00","3,83,232.30"\n`;
    const second = await ok(await go(w.accountant, 'POST', '/api/bank/statements', { accountId: bank, content: extra, mapping: HDFC }), 201);
    expect(second).toMatchObject({ imported: 1, duplicates: 4 });
    expect(await ok(await go(w.accountant, 'GET', `/api/bank/statements?accountId=${bank}`))).toHaveLength(2);
    const audit = await w.db.select().from(auditLog).where(eq(auditLog.entity, 'bank_statements'));
    expect(audit).toHaveLength(2);
  });

  it('refuses non-bank ledgers, empty files and users without the permission', async () => {
    expect((await go(w.accountant, 'POST', '/api/bank/statements', { accountId: w.A['1110'], content: STATEMENT, mapping: HDFC })).json().code).toBe('NOT_A_BANK_ACCOUNT');
    expect((await go(w.accountant, 'POST', '/api/bank/statements', { accountId: bank, content: 'Date,Narration\n', mapping: HDFC })).statusCode).toBe(422);
    expect((await go(w.manager, 'POST', '/api/bank/statements', { accountId: bank, content: STATEMENT, mapping: HDFC })).statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', `/api/bank/lines?accountId=${bank}`)).statusCode).toBe(403);
  });
});

describe('matching and the reconciliation statement', () => {
  it('auto-matches by amount within the date window and leaves the rest', async () => {
    const r = await ok(await go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank, dateWindowDays: 7 }));
    expect(r).toEqual({ matched: 2, ambiguous: 0, remaining: 3 });
    expect(await line('NEFT CR-N123456789')).toMatchObject({ status: 'matched', matchMethod: 'auto', entryNo: expect.stringMatching(/^RV\//) });
    expect(await line('CHQ PAID')).toMatchObject({ status: 'matched', entryNo: expect.stringMatching(/^PV\//) });
    expect(await line('SMS')).toMatchObject({ status: 'unmatched' });
  });

  it('unmatches and matches by hand, refusing a different amount or an entry already used', async () => {
    const neft = await line('NEFT CR-N123456789');
    await ok(await go(w.accountant, 'POST', `/api/bank/lines/${neft.id}/unmatch`));
    expect(await line('NEFT CR-N123456789')).toMatchObject({ status: 'unmatched', journalLineId: null });
    const books = await ok(await go(w.accountant, 'GET', `/api/bank/book-lines?accountId=${bank}&unmatched=1`));
    expect(books.map((b: { amountPaise: number }) => b.amountPaise)).toEqual([50_000_000, -5_000_000]);
    const steel = books.find((b: { amountPaise: number }) => b.amountPaise === -5_000_000);
    expect((await go(w.accountant, 'POST', `/api/bank/lines/${neft.id}/match`, { journalLineId: steel.journalLineId })).json().code).toBe('AMOUNT_MISMATCH');
    const cheque = await line('CHQ PAID');
    expect((await go(w.accountant, 'POST', `/api/bank/lines/${neft.id}/match`, { journalLineId: cheque.journalLineId })).json().code).toBe('BOOK_LINE_MATCHED');
    const receipt = books.find((b: { amountPaise: number }) => b.amountPaise === 50_000_000);
    expect(await ok(await go(w.accountant, 'POST', `/api/bank/lines/${neft.id}/match`, { journalLineId: receipt.journalLineId }))).toMatchObject({ status: 'matched', matchMethod: 'manual' });
    expect((await go(w.accountant, 'POST', `/api/bank/lines/${neft.id}/match`, { journalLineId: receipt.journalLineId })).json().code).toBe('ALREADY_MATCHED');
  });

  it('raises a draft voucher for a bank-only line; once approved, auto-match pairs them', async () => {
    const sms = await line('SMS');
    expect((await go(w.accountant, 'POST', `/api/bank/lines/${sms.id}/voucher`, { accountId: w.A['1110'], narration: 'x' })).json().code).toBe('USE_CONTRA');
    const raised = await ok(await go(w.accountant, 'POST', `/api/bank/lines/${sms.id}/voucher`, { accountId: w.A['5850'], narration: 'SMS charges for the quarter' }), 201);
    expect(raised.line).toMatchObject({ status: 'voucher_pending', voucherId: raised.voucherId });
    const v = await ok(await go(w.accountant, 'GET', `/api/vouchers/${raised.voucherId}`));
    expect(v).toMatchObject({ type: 'payment', status: 'draft', date: '2026-12-05', amountPaise: 1_770 });
    // Not posted yet: auto-match leaves it.
    expect((await ok(await go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank }))).matched).toBe(0);
    await post(raised.voucherId);
    expect((await ok(await go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank }))).matched).toBe(1);
    expect(await line('SMS')).toMatchObject({ status: 'matched', matchMethod: 'auto' });
  });

  it('sets aside a line with a reason and can bring it back', async () => {
    const extra = await line('NEFT CR-N123456790');
    expect((await go(w.accountant, 'POST', `/api/bank/lines/${extra.id}/ignore`, { reason: '' })).statusCode).toBe(400);
    expect(await ok(await go(w.accountant, 'POST', `/api/bank/lines/${extra.id}/ignore`, { reason: 'Test credit by the bank, reversed next day' }))).toMatchObject({ status: 'ignored' });
    expect((await go(w.accountant, 'POST', `/api/bank/lines/${extra.id}/ignore`, { reason: 'again' })).json().code).toBe('NOT_UNMATCHED');
  });

  it('builds the reconciliation statement: book balance to bank balance with no difference', async () => {
    const s = await ok(await go(w.manager, 'GET', `/api/bank/reconciliation?accountId=${bank}&asOf=2026-12-07`));
    expect(s.bookBalancePaise).toBe(33_198_230);
    expect(s.unpresentedPayments).toMatchObject({ totalPaise: 5_000_000, items: [expect.objectContaining({ narration: 'Steel advance, cheque 000042' })] });
    expect(s.uncreditedReceipts.totalPaise).toBe(0);
    expect(s.bankDebitsNotInBooks.totalPaise).toBe(0);
    expect(s.bankCreditsNotInBooks).toMatchObject({ totalPaise: 25_000, items: [expect.objectContaining({ description: 'CREDIT INTEREST' })] });
    expect(s).toMatchObject({ computedBankBalancePaise: 38_223_230, statementBalancePaise: 38_223_230, statementBalanceDate: '2026-12-07', differencePaise: 0 });
    const accounts = await ok(await go(w.accountant, 'GET', '/api/bank/accounts'));
    expect(accounts[0]).toMatchObject({ statementLines: 5, unreconciledLines: 1, lastStatementDate: '2026-12-09' });
  });
});
