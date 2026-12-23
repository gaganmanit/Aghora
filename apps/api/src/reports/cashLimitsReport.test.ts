import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachReceipt, call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

/** Pass 9, 1.2: Reports → Cash above the limits, for a month. */
let w: VoucherWorld;
beforeAll(async () => {
  w = await voucherWorld();
});
afterAll(async () => {
  await w.ctx.close();
});

async function posted(body: Record<string, unknown>, reason?: string): Promise<string> {
  const res = await call(w.app, w.accountant, 'POST', '/api/vouchers', body);
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id;
  await attachReceipt(w, id);
  for (const [u, a, b] of [[w.accountant, 'submit', {}], [w.manager, 'verify', {}], [w.owner, 'approve', reason ? { cashLimitReason: reason } : {}]] as const) {
    const r = await call(w.app, u, 'POST', `/api/vouchers/${id}/${a}`, b);
    expect(r.statusCode, r.body).toBe(200);
  }
  return id;
}

describe('cash above the limits', () => {
  it('month list names both kinds', async () => {
    const pay = (amount: number, date: string) => ({
      type: 'payment', date, narration: 'Sand',
      lines: [{ accountId: w.A['2110'], partyId: w.vendorId, debitPaise: amount }, { accountId: w.A['1110'], creditPaise: amount }],
    });
    await posted(pay(600_000, '2027-01-12'));
    await posted(pay(500_000, '2027-01-12'));
    await posted(pay(900_000, '2027-01-13')); // under the limit on its own day
    await posted(
      {
        type: 'receipt', date: '2027-01-20', narration: 'Stage 2 in cash',
        lines: [{ accountId: w.A['1110'], debitPaise: 20_000_000 }, { accountId: w.A['1130'], partyId: w.clientId, creditPaise: 20_000_000 }],
      },
      'Client paid at site; CA informed',
    );
    await posted(pay(2_000_000, '2027-02-02')); // another month

    const res = await call(w.app, w.accountant, 'GET', '/api/reports/cash-limits?month=2027-01');
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json();
    expect(r.month).toBe('2027-01');
    expect(r.note).toContain('CA to confirm');
    expect(r.rows).toEqual([
      expect.objectContaining({ kind: 'payment', partyName: 'Shree Cement', date: '2027-01-12', totalPaise: 1_100_000, label: 'Over ₹10,000 in cash', docNos: ['PV/26-27/00001', 'PV/26-27/00002'] }),
      expect.objectContaining({ kind: 'receipt', partyName: 'Mr Verma', date: '2027-01-20', totalPaise: 20_000_000, label: '₹2 lakh or more received in cash', docNos: ['RV/26-27/00001'] }),
    ]);

    const csv = await call(w.app, w.accountant, 'GET', '/api/reports/cash-limits?month=2027-01&format=csv');
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split('\r\n')[0]).toBe('Date,Party,Kind,Total,Vouchers');
    expect(csv.body).toContain('2027-01-12,Shree Cement,Over ₹10,000 in cash'.replace('Over ₹10,000 in cash', '"Over ₹10,000 in cash"'));

    expect((await call(w.app, w.supervisor, 'GET', '/api/reports/cash-limits?month=2027-01')).statusCode).toBe(403);
  });
});
