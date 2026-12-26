import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bookings } from '../db/schema/sales.js';
import { attachReceipt, billWorld, call, type BillWorld } from '../test/fixtures.js';
import { outputInvoice, postVoucher } from '../test/gst.js';

// Pass 10, 1.6 (research A4): GSTR-1 tables 12 and 13 as the portal has them now.
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T06:00:00Z') });
  w = await billWorld();
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

describe('GSTR-1 tables 12 and 13', () => {
  it('registered and unregistered buyers in separate HSN tables', async () => {
    await outputInvoice(w, '2026-11-10', 45_000_000, 1800);
    const i = ok(await call(w.app, w.accountant, 'POST', '/api/sales-invoices', {
      partyId: w.clientId, projectId: w.projectId, invoiceDate: '2026-11-12', placeOfSupply: '23',
      lines: [{ description: 'RCC work', sac: '995411', taxablePaise: 30_000_000, gstBps: 1800 }],
    }), 201);
    for (const [u, a] of [['accountant', 'submit'], ['manager', 'verify'], ['owner', 'approve']] as const) ok(await call(w.app, w[u], 'POST', `/api/sales-invoices/${i.id}/${a}`, {}));

    const g = ok(await call(w.app, w.accountant, 'GET', '/api/gst/gstr1?period=2026-11'));
    const taxable = (rows: Array<{ taxablePaise: number }>) => rows.reduce((t, r) => t + r.taxablePaise, 0);
    expect(taxable(g.hsnB2b)).toBe(45_000_000);
    expect(taxable(g.hsnB2c)).toBe(30_000_000);
    expect(taxable(g.hsn)).toBe(75_000_000);
    expect(g.totals.all.taxablePaise).toBe(75_000_000);
    expect(g.hsnB2b[0]).toMatchObject({ sac: '995411', gstBps: 1800, count: 1 });
  });

  it('documents issued lists receipt vouchers with cancelled counts', async () => {
    const [b] = await w.db.insert(bookings).values({
      bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
      bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 100_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
    }).returning();
    const ids: string[] = [];
    for (const amountPaise of [1_000_000, 2_000_000]) {
      const { voucherId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${b!.id}/receipts`, { kind: 'payment', date: '2026-12-05', cashBankAccountId: w.A['1110'], amountPaise }), 201);
      await attachReceipt(w, voucherId);
      await postVoucher(w, voucherId);
      ids.push(voucherId);
    }
    ok(await call(w.app, w.owner, 'POST', `/api/vouchers/${ids[1]}/cancel`, { date: '2026-12-06', comment: 'Fictional cheque returned' }));
    // A draft receipt has no number yet and is not a document issued.
    ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${b!.id}/receipts`, { kind: 'payment', date: '2026-12-07', cashBankAccountId: w.A['1110'], amountPaise: 500_000 }), 201);

    const g = ok(await call(w.app, w.accountant, 'GET', '/api/gst/gstr1?period=2026-12'));
    const rv = g.documents.find((d: { nature: string }) => d.nature === 'Receipt voucher');
    expect(rv).toMatchObject({ total: 2, cancelled: 1 });
    expect(rv.from).toMatch(/^RV\//);
    expect(g.documents.find((d: { nature: string }) => d.nature === 'Invoices for outward supply')).toBeUndefined();
    const nov = ok(await call(w.app, w.accountant, 'GET', '/api/gst/gstr1?period=2026-11'));
    expect(nov.documents.map((d: { nature: string }) => d.nature)).toEqual(['Invoices for outward supply']);
  });
});
