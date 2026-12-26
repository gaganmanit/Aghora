import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, lte, sql } from 'drizzle-orm';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { attachReceipt, billWorld, call, entryLines, type BillWorld, type Signed } from '../test/fixtures.js';
import { inputBill, outputInvoice, postVoucher } from '../test/gst.js';

/**
 * Pass 10, 1.5 (research A3): after GSTR-3B is filed, the set-off the portal made is copied into
 * the books as a draft journal, and the cash paid by challan as a draft bank payment. Both go
 * through maker-checker; their lines stay as made.
 */
let w: BillWorld;
let bank: string;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

/** Balance of an account (debit − credit) to a date. */
async function balance(code: string, to: string) {
  const [r] = await w.db
    .select({ v: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.code, code), lte(journalEntries.date, to)));
  return r?.v ?? 0;
}

beforeAll(async () => {
  w = await billWorld();
  // November: ₹1,50,000 CGST and SGST output (₹25,00,000 at 12%), ₹90,000 of each input (₹10,00,000 at 18%).
  await outputInvoice(w, '2026-11-10', 250_000_000, 1200);
  await inputBill(w, 'NOV-1', '2026-11-12', 100_000_000, 1800);
  const groups = (await ok(await go(w.owner, 'GET', '/api/accounts'))) as Array<{ id: string; code: string }>;
  bank = (await ok(await go(w.owner, 'POST', '/api/accounts', { code: '1121', name: 'HDFC Current A/c (fictional)', parentId: groups.find((a) => a.code === '1120')!.id, isCashBank: true }), 201)).id;
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('set-off and GST payment', () => {
  it('not before GSTR-3B is filed', async () => {
    const res = await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-11' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('GSTR3B_NOT_FILED');
  });

  let journalId: string;
  it('set-off clears what was used', async () => {
    await ok(await go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period: '2026-11', filedOn: '2026-12-20', reference: 'AA231226000123X' }), 201);
    const v = await ok(await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-11' }), 201);
    journalId = v.id;
    expect(v).toMatchObject({ type: 'journal', status: 'draft', date: '2026-11-30', narration: 'GST set-off for Nov 2026 as filed in GSTR-3B' });
    const code = async (id: string) => (await ok(await go(w.accountant, 'GET', '/api/accounts'))).find((a: { id: string }) => a.id === id).code;
    const lines = await Promise.all(v.lines.map(async (l: { accountId: string; debitPaise: number; creditPaise: number }) => [await code(l.accountId), l.debitPaise, l.creditPaise]));
    expect(lines.sort()).toEqual([['1170', 0, 9_000_000], ['1171', 0, 9_000_000], ['2130', 9_000_000, 0], ['2131', 9_000_000, 0]].sort());
  });

  it('second set-off for the month is refused', async () => {
    const res = await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-11' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('SET_OFF_EXISTS');
  });

  it('changed lines are refused', async () => {
    const v = await ok(await go(w.accountant, 'GET', `/api/vouchers/${journalId}`));
    const lines = v.lines.map((l: { accountId: string; debitPaise: number; creditPaise: number }) => ({
      accountId: l.accountId,
      debitPaise: l.debitPaise ? l.debitPaise - 100 : 0,
      creditPaise: l.creditPaise ? l.creditPaise - 100 : 0,
    }));
    await ok(await go(w.accountant, 'PATCH', `/api/vouchers/${journalId}`, { lines }));
    const res = await go(w.accountant, 'POST', `/api/vouchers/${journalId}/submit`);
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('SET_OFF_CHANGED');
    // Put back as made.
    await ok(await go(w.accountant, 'PATCH', `/api/vouchers/${journalId}`, { lines: v.lines.map((l: { accountId: string; debitPaise: number; creditPaise: number }) => ({ accountId: l.accountId, debitPaise: l.debitPaise, creditPaise: l.creditPaise })) }));
  });

  it('payment leaves both ledgers at zero', async () => {
    expect((await go(w.accountant, 'POST', '/api/gst/set-off/2026-11/payment', { bankAccountId: w.A['1110'], cpin: '26122300012345', cin: 'HDFC26122300012345', challanDate: '2026-12-20' })).json().code).toBe('GST_PAID_FROM_BANK');
    const p = await ok(await go(w.accountant, 'POST', '/api/gst/set-off/2026-11/payment', { bankAccountId: bank, cpin: '26122300012345', cin: 'HDFC26122300012345', challanDate: '2026-12-20' }), 201);
    expect(p).toMatchObject({ type: 'payment', status: 'draft', date: '2026-12-20', instrumentRef: 'HDFC26122300012345' });
    expect(p.narration).toContain('26122300012345');
    await postVoucher(w, journalId);
    await attachReceipt(w, p.id);
    await postVoucher(w, p.id);
    const posted = await ok(await go(w.accountant, 'GET', `/api/vouchers/${p.id}`));
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      expect.objectContaining({ code: '1121', debit: 0, credit: 12_000_000 }),
      expect.objectContaining({ code: '2130', debit: 6_000_000, credit: 0 }),
      expect.objectContaining({ code: '2131', debit: 6_000_000, credit: 0 }),
    ]);
    expect(await balance('2130', '2026-12-31')).toBe(0);
    expect(await balance('1170', '2026-12-31')).toBe(0);
    expect(await balance('2131', '2026-12-31')).toBe(0);
    expect(await balance('1171', '2026-12-31')).toBe(0);
    // The month's summary names both.
    const s = await ok(await go(w.manager, 'GET', '/api/gst/summary?period=2026-11'));
    expect(s.setOff).toMatchObject({ journalVoucherId: journalId, journalStatus: 'posted', paymentVoucherId: p.id, paymentStatus: 'posted', cpin: '26122300012345' });
    expect(s.gstr3bFiled).toBe(true);
  });

  it('nothing to pay, and a second payment, are refused', async () => {
    expect((await go(w.accountant, 'POST', '/api/gst/set-off/2026-11/payment', { bankAccountId: bank, cpin: '26122300012345', cin: 'HDFC26122300012345', challanDate: '2026-12-20' })).json().code).toBe('GST_PAYMENT_EXISTS');
    // October: nothing filed, nothing to pay.
    await ok(await go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period: '2026-10', filedOn: '2026-11-20', reference: 'AA231126000123X' }), 201);
    expect((await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-10' })).json().code).toBe('NOTHING_TO_SET_OFF');
  });

  it('supervisor cannot set off', async () => {
    expect((await go(w.supervisor, 'POST', '/api/gst/set-off', { period: '2026-11' })).statusCode).toBe(403);
    expect((await go(w.manager, 'POST', '/api/gst/set-off', { period: '2026-11' })).statusCode).toBe(403);
  });
});
