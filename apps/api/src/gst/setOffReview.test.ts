import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { gstSetOffs } from '../db/schema/gst.js';
import { attachReceipt, billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { inputBill, outputInvoice, postVoucher } from '../test/gst.js';

/**
 * Pass 10 review: I-1 (the set-off of a locked month posts on the first open day), I-2 (a month
 * already paid never gets a second GST payment), I-6 (Rule 88A order in the journal) and M-2 (the
 * payment voucher stays balanced when a head's cash is not above zero).
 */
let w: BillWorld;
let bank: string;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const filed = (period: string, filedOn: string) => go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period, filedOn, reference: `AA23${period.replace('-', '')}0001X` });
const pay = (period: string, challanDate: string) =>
  go(w.accountant, 'POST', `/api/gst/set-off/${period}/payment`, { bankAccountId: bank, cpin: `${period.replace('-', '')}00012345`, cin: `HDFC${period.replace('-', '')}0001`, challanDate });
const step = (user: Signed, id: string, action: string, body: Record<string, unknown> = {}) => go(user, 'POST', `/api/vouchers/${id}/${action}`, body);

/** One month of ₹1,50,000 CGST and SGST output (₹25,00,000 at 12%) and ₹90,000 of each input (₹10,00,000 at 18%). */
async function month(m: string, billNo: string) {
  await outputInvoice(w, `${m}-10`, 250_000_000, 1200);
  await inputBill(w, billNo, `${m}-12`, 100_000_000, 1800);
}

beforeAll(async () => {
  w = await billWorld();
  const groups = (await ok(await go(w.owner, 'GET', '/api/accounts'))) as Array<{ id: string; code: string }>;
  bank = (await ok(await go(w.owner, 'POST', '/api/accounts', { code: '1121', name: 'HDFC Current A/c (fictional)', parentId: groups.find((a) => a.code === '1120')!.id, isCashBank: true }), 201)).id;
  await month('2026-06', 'JUN-1');
  await month('2026-07', 'JUL-1');
  await month('2026-08', 'AUG-1');
  await month('2026-09', 'SEP-1');
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('review I-2: a month already paid', () => {
  let journalId: string;
  let paymentId: string;
  it('set-off and payment posted for June', async () => {
    await ok(await filed('2026-06', '2026-07-20'), 201);
    journalId = (await ok(await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-06' }), 201)).id;
    await postVoucher(w, journalId);
    const p = await ok(await pay('2026-06', '2026-07-20'), 201);
    paymentId = p.id;
    await attachReceipt(w, paymentId);
    await postVoucher(w, paymentId);
  });

  it('the journal cancelled, making the set-off again is refused while the payment is posted, and no second payment can be drafted', async () => {
    await ok(await step(w.owner, journalId, 'cancel', { comment: 'Wrong heads' }));
    const again = await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-06' });
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json().code).toBe('SET_OFF_PAYMENT_LIVE');
    expect(again.json().message).toContain('Jun 2026');
    const second = await pay('2026-06', '2026-07-21');
    expect(second.statusCode, second.body).toBe(409);
    // The row and its payment link are kept.
    const [row] = await w.db.select().from(gstSetOffs).where(eq(gstSetOffs.period, '2026-06'));
    expect(row).toMatchObject({ journalVoucherId: journalId, paymentVoucherId: paymentId, cpin: '20260600012345' });
  });

  it('once the payment is cancelled too, the set-off is made again on the same row, with the earlier one in the audit', async () => {
    await ok(await step(w.owner, paymentId, 'cancel', { comment: 'Set-off made again' }));
    const v = await ok(await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-06' }), 201);
    expect(v.id).not.toBe(journalId);
    const [row] = await w.db.select().from(gstSetOffs).where(eq(gstSetOffs.period, '2026-06'));
    expect(row).toMatchObject({ journalVoucherId: v.id, paymentVoucherId: paymentId });
    const audit = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'gst_set_offs'), eq(auditLog.entityId, '2026-06'), eq(auditLog.action, 'remake')));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.before).toMatchObject({ journalVoucherId: journalId, paymentVoucherId: paymentId, cpin: '20260600012345' });
    // Exactly one live payment again.
    await postVoucher(w, v.id);
    const p2 = await ok(await pay('2026-06', '2026-07-22'), 201);
    expect((await pay('2026-06', '2026-07-22')).json().code).toBe('GST_PAYMENT_EXISTS');
    expect(p2.id).not.toBe(paymentId);
  });
});

describe('review I-1: the month is locked before the set-off is made', () => {
  it('a set-off made after July is locked is dated the first open day, and posts', async () => {
    await ok(await filed('2026-07', '2026-08-20'), 201);
    await ok(await go(w.owner, 'POST', '/api/periods/2026-07/lock'));
    const v = await ok(await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-07' }), 201);
    expect(v.date).toBe('2026-08-01');
    expect(v.narration).toBe('GST set-off for Jul 2026 as filed in GSTR-3B');
    await postVoucher(w, v.id);
    const s = await ok(await go(w.manager, 'GET', '/api/gst/summary?period=2026-07'));
    expect(s.setOff).toMatchObject({ journalVoucherId: v.id, journalStatus: 'posted', journalDate: '2026-08-01' });
  });

  it('a set-off made while August was open, then August locked: the date moves to the first open day and it posts', async () => {
    await ok(await filed('2026-08', '2026-09-20'), 201);
    const v = await ok(await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-08' }), 201);
    expect(v.date).toBe('2026-08-31');
    await ok(await step(w.accountant, v.id, 'submit'));
    await ok(await step(w.manager, v.id, 'verify'));
    await ok(await go(w.owner, 'POST', '/api/periods/2026-08/lock'));
    // Review N-2: the approval names the day it must move to.
    const stuck = await step(w.owner, v.id, 'approve');
    expect(stuck.json()).toMatchObject({ code: 'SET_OFF_DATE', message: 'Date the set-off journal for Aug 2026 on 1 Sep 2026, the first open day: Aug 2026 is locked. Its GST month stays Aug 2026.' });
    // The owner sends it back; the accountant moves it to the first open day.
    await ok(await step(w.owner, v.id, 'reject', { comment: 'August is locked' }));
    const draft = await ok(await go(w.accountant, 'GET', `/api/vouchers/${v.id}`));
    const lines = draft.lines.map((l: { accountId: string; debitPaise: number; creditPaise: number }) => ({ accountId: l.accountId, debitPaise: l.debitPaise, creditPaise: l.creditPaise }));
    // Before the month end is still refused.
    await ok(await go(w.accountant, 'PATCH', `/api/vouchers/${v.id}`, { date: '2026-08-30', lines }));
    expect((await step(w.accountant, v.id, 'submit')).json().code).toBe('SET_OFF_DATE');
    await ok(await go(w.accountant, 'PATCH', `/api/vouchers/${v.id}`, { date: '2026-09-01', lines }));
    await postVoucher(w, v.id);
    const posted = await ok(await go(w.accountant, 'GET', `/api/vouchers/${v.id}`));
    expect(posted).toMatchObject({ status: 'posted', date: '2026-09-01' });
  });
});

describe('review I-6: the set-off journal uses IGST credit first (Rule 88A)', () => {
  it('September with IGST credit above the CGST and SGST shortfall', async () => {
    // ₹1,80,000 IGST credit from the Maharashtra supplier (₹10,00,000 at 18%).
    const b = await ok(
      await go(w.accountant, 'POST', '/api/purchase-bills', {
        partyId: w.mhVendorId, billNo: 'MH-SEP-1', billDate: '2026-09-14', projectId: w.projectId, placeOfSupply: '23',
        lines: [{ description: 'Steel', hsnSac: '7214', accountId: w.A['5100'], qty: '1', unit: 'lot', ratePaise: 100_000_000, gstBps: 1800 }],
      }),
      201,
    );
    expect((await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: b.id }, { filename: 'b.jpg', content: SAMPLE.jpeg })).statusCode).toBe(201);
    for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/purchase-bills/${b.id}/${a}`, {}));
    const s = await ok(await go(w.manager, 'GET', '/api/gst/summary?period=2026-09'));
    // Liability ₹1,50,000 each; credit CGST and SGST ₹90,000 each, IGST ₹1,80,000.
    expect(s.books.utilisation).toEqual([
      { from: 'igst', to: 'cgst', paise: 9_000_000 },
      { from: 'igst', to: 'sgst', paise: 9_000_000 },
      { from: 'cgst', to: 'cgst', paise: 6_000_000 },
      { from: 'sgst', to: 'sgst', paise: 6_000_000 },
    ]);
    expect(s.books.carryForward).toEqual({ cgst: 3_000_000, sgst: 3_000_000, igst: 0 });
    await ok(await filed('2026-09', '2026-10-20'), 201);
    const v = await ok(await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-09' }), 201);
    await postVoucher(w, v.id);
    const posted = await ok(await go(w.accountant, 'GET', `/api/vouchers/${v.id}`));
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      expect.objectContaining({ code: '1170', debit: 0, credit: 6_000_000 }),
      expect.objectContaining({ code: '1171', debit: 0, credit: 6_000_000 }),
      expect.objectContaining({ code: '1172', debit: 0, credit: 18_000_000 }),
      expect.objectContaining({ code: '2130', debit: 15_000_000, credit: 0 }),
      expect.objectContaining({ code: '2131', debit: 15_000_000, credit: 0 }),
    ]);
    expect((await pay('2026-09', '2026-10-20')).json().code).toBe('NOTHING_TO_PAY');
  });
});

describe('review M-2: a head with no cash', () => {
  it('the bank is credited with what the heads pay, so the voucher balances', async () => {
    // A hand-typed or future figure with one head below zero.
    await w.db.execute(sql`update gst_set_offs set computed = jsonb_set(computed, '{netPayable}', '{"cgst": 500000, "sgst": -100, "igst": 0}'::jsonb) where period = '2026-07'`);
    const p = await ok(await pay('2026-07', '2026-10-20'), 201);
    const lines = p.lines as Array<{ debitPaise: number; creditPaise: number }>;
    expect(lines.reduce((s, l) => s + l.debitPaise, 0)).toBe(500_000);
    expect(lines.reduce((s, l) => s + l.creditPaise, 0)).toBe(500_000);
  });
});
