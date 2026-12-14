import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;

const go = (user: Signed, url: string) => call(w.app, user, 'GET', url);
const post = (user: Signed, url: string, payload?: unknown) => call(w.app, user, 'POST', url, payload);

async function draft(body: Record<string, unknown>) {
  const res = await post(w.accountant, '/api/vouchers', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function voucher(body: Record<string, unknown>) {
  const res = await post(w.accountant, '/api/vouchers', body);
  expect(res.statusCode, res.body).toBe(201);
  const id: string = res.json().id;
  await attachReceipt(w, id);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const r = await post(user, `/api/vouchers/${id}/${action}`);
    expect(r.statusCode, r.body).toBe(200);
  }
  return id;
}

/**
 * - 2026-11-20 receipt: client pays ₹50,000 into cash against revenue billed on the debtor
 *   (journal: debtor billed ₹80,000 revenue on P-1, then ₹50,000 received)
 * - 2026-12-05 payment: ₹12,000 materials on P-1 bought on credit from the vendor
 * - 2026-12-06 payment: ₹2,000 paid to the vendor in cash
 * - 2025-12-01 (last FY): ₹1,000 materials on P-1 in cash; counts in cash but not FY costs
 */
beforeAll(async () => {
  w = await voucherWorld();
  await voucher({
    type: 'journal',
    date: '2026-11-20',
    narration: 'Running bill 1',
    lines: [
      { accountId: w.A['1130'], partyId: w.clientId, debitPaise: 8_000_000 },
      { accountId: w.A['4100'], projectId: w.projectId, creditPaise: 8_000_000 },
    ],
  });
  await voucher({
    type: 'receipt',
    date: '2026-11-21',
    narration: 'Client payment',
    lines: [
      { accountId: w.A['1110'], debitPaise: 5_000_000 },
      { accountId: w.A['1130'], partyId: w.clientId, creditPaise: 5_000_000 },
    ],
  });
  await voucher({
    type: 'journal',
    date: '2026-12-05',
    narration: 'Cement on credit',
    lines: [
      { accountId: w.A['5100'], projectId: w.projectId, debitPaise: 1_200_000 },
      { accountId: w.A['2110'], partyId: w.vendorId, creditPaise: 1_200_000 },
    ],
  });
  await voucher({
    type: 'payment',
    date: '2026-12-06',
    narration: 'Part payment to vendor',
    lines: [
      { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 200_000 },
      { accountId: w.A['1110'], creditPaise: 200_000 },
    ],
  });
  await voucher({
    type: 'payment',
    date: '2025-12-01',
    narration: 'Old materials',
    lines: [
      { accountId: w.A['5100'], projectId: w.projectId, debitPaise: 100_000 },
      { accountId: w.A['1110'], creditPaise: 100_000 },
    ],
  });
});

const cashPayment = (narration: string, paise: number) => ({
  type: 'payment',
  date: '2026-12-10',
  narration,
  lines: [
    { accountId: w.A['5800'], debitPaise: paise },
    { accountId: w.A['1110'], creditPaise: paise },
  ],
});

afterAll(async () => {
  await w.ctx.close();
});

describe('GET /api/dashboard/summary', () => {
  it('is for office roles with reports access only', async () => {
    expect((await go(w.supervisor, '/api/dashboard/summary')).statusCode).toBe(403);
    for (const user of [w.owner, w.manager, w.accountant]) {
      expect((await go(user, '/api/dashboard/summary?date=2026-12-11')).statusCode).toBe(200);
    }
  });

  it('rejects unknown query fields and bad dates', async () => {
    expect((await go(w.owner, '/api/dashboard/summary?date=2026-13-01')).statusCode).toBe(400);
    expect((await go(w.owner, '/api/dashboard/summary?foo=1')).statusCode).toBe(400);
  });

  it('gives cash, receivables, payables and FY project costs as at the date', async () => {
    const res = await go(w.owner, '/api/dashboard/summary?date=2026-12-11');
    expect(res.statusCode, res.body).toBe(200);
    const s = res.json();
    expect(s).toMatchObject({
      asOf: '2026-12-11',
      fy: '26-27',
      fyFrom: '2026-04-01',
      cashBankPaise: 5_000_000 - 200_000 - 100_000,
      receivablesPaise: 3_000_000,
      payablesPaise: 1_000_000,
    });
    expect(s.projects).toEqual([
      { projectId: w.projectId, projectCode: 'P-1', projectName: 'Verma House', costPaise: 1_200_000, revenuePaise: 8_000_000 },
    ]);
  });

  it('takes balances as at an earlier date', async () => {
    const s = (await go(w.owner, '/api/dashboard/summary?date=2026-11-30')).json();
    expect(s.cashBankPaise).toBe(5_000_000 - 100_000);
    expect(s.payablesPaise).toBe(0);
  });

  it('lists the latest posted entries, newest first, with their debit total', async () => {
    const s = (await go(w.accountant, '/api/dashboard/summary?date=2026-12-11')).json();
    expect(s.recent.map((r: { narration: string }) => r.narration)).toEqual([
      'Old materials',
      'Part payment to vendor',
      'Cement on credit',
      'Client payment',
      'Running bill 1',
    ]);
    expect(s.recent[1]).toMatchObject({ sourceType: 'payment_voucher', amountPaise: 200_000, reversal: false });
    expect(s.recent[1].sourceId).toEqual(expect.any(String));
  });

  it('counts open documents by status and lists the newest, without posting anything', async () => {
    const before = (await go(w.owner, '/api/dashboard/summary?date=2026-12-11')).json();
    expect(before.openCounts).toEqual({ draft: 0, submitted: 0, verified: 0 });
    expect(before.open).toEqual([]);

    await draft(cashPayment('Tea for site', 30_000));
    const submitted = await draft(cashPayment('Stationery', 45_000));
    await attachReceipt(w, submitted);
    expect((await post(w.accountant, `/api/vouchers/${submitted}/submit`)).statusCode).toBe(200);

    const s = (await go(w.owner, '/api/dashboard/summary?date=2026-12-11')).json();
    expect(s.openCounts).toEqual({ draft: 1, submitted: 1, verified: 0 });
    expect(s.open).toEqual([
      expect.objectContaining({ docType: 'voucher', id: submitted, status: 'submitted', amountPaise: 45_000, narration: 'Stationery' }),
      expect.objectContaining({ docType: 'voucher', status: 'draft', amountPaise: 30_000, narration: 'Tea for site' }),
    ]);
    expect(s.cashBankPaise).toBe(before.cashBankPaise);
  });
});
