import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { firstOpenDay } from '../accounting/periods.js';
import { journalEntries } from '../db/schema/accounting.js';
import { gstSummary } from '../reports/gst-summary.js';
import { tdsQuarter } from '../reports/tdsRegister.js';
import { trialBalance } from '../reports/trial-balance.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/**
 * Pass 10, 1.1 (research P1): a supplier bill dated in a month that is already locked is posted
 * on the first open day. The bill date stays as printed; the books, the GST working and the TDS
 * working take it in the posting month.
 */
let w: BillWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

/** ₹50,000 + 18% (intra-state) from the GST-registered contractor in MP. */
const billBody = (billNo: string, extra: Record<string, unknown> = {}) => ({
  partyId: w.contractorId,
  billNo,
  billDate: '2026-12-20',
  projectId: w.projectId,
  placeOfSupply: '23',
  lines: [{ description: 'Shuttering material', hsnSac: '4418', accountId: w.A['5100'], qty: '1', unit: 'lot', ratePaise: 5_000_000, gstBps: 1800 }],
  ...extra,
});

async function post(id: string) {
  await ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/purchase-bills/${id}/${a}`));
}

beforeAll(async () => {
  // January 2027: December's books are closed and a late December bill arrives.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T05:00:00Z') });
  w = await billWorld();
  await setSetting(w.db, 'tds.sections', { '194C-IND': 100, '194C-OTH': 200 });
});

afterAll(async () => {
  await w.ctx.close();
  vi.useRealTimers();
});

describe('posting date of a late supplier bill', () => {
  it('first open day skips locked months', async () => {
    expect(await firstOpenDay(w.db, '2026-12-20')).toBe('2026-12-20');
    await ok(await go(w.owner, 'POST', '/api/periods/2026-12/lock'));
    expect(await firstOpenDay(w.db, '2026-12-20')).toBe('2027-01-01');
    await ok(await go(w.owner, 'POST', '/api/periods/2027-01/lock'));
    expect(await firstOpenDay(w.db, '2026-12-20')).toBe('2027-02-01');
    await ok(await go(w.owner, 'POST', '/api/periods/2027-01/unlock'));
    expect(await ok(await go(w.accountant, 'GET', '/api/periods/first-open?date=2026-12-20'))).toEqual({ date: '2027-01-01', reason: 'locked', openingAsOf: null });
    expect((await go(w.supervisor, 'GET', '/api/periods/first-open?date=2026-12-20')).statusCode).toBe(403);
  });

  it('posting date defaults to the bill date', async () => {
    const b = await ok(await go(w.accountant, 'POST', '/api/purchase-bills', billBody('PD-1', { billDate: '2027-01-02' })), 201);
    expect(b).toMatchObject({ billDate: '2027-01-02', postingDate: '2027-01-02' });
  });

  it('posting date before the bill date is refused', async () => {
    const res = await go(w.accountant, 'POST', '/api/purchase-bills', billBody('PD-2', { billDate: '2027-01-02', postingDate: '2027-01-01' }));
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('POSTING_BEFORE_BILL');
  });

  it('posting date after today is refused', async () => {
    const res = await go(w.accountant, 'POST', '/api/purchase-bills', billBody('PD-3', { postingDate: '2027-01-06' }));
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('POSTING_AFTER_TODAY');
  });

  it('locked posting month is refused early', async () => {
    const res = await go(w.accountant, 'POST', '/api/purchase-bills', billBody('PD-4', { postingDate: '2026-12-31' }));
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('PERIOD_LOCKED');
    expect(res.json().message).toContain('1 Jan 2027');
    expect(res.json().message).toContain('December 2026 is locked');
  });

  let lateBillId: string;
  it('bill in a locked month posts on the first open day', async () => {
    const before = await trialBalance(w.db, '2026-04-01', '2026-12-31');
    const b = await ok(await go(w.accountant, 'POST', '/api/purchase-bills', billBody('RCW/301', { postingDate: '2027-01-01', tdsSection: '194C-OTH' })), 201);
    lateBillId = b.id;
    await post(b.id);
    const bill = await ok(await go(w.accountant, 'GET', `/api/purchase-bills/${b.id}`));
    expect(bill).toMatchObject({ billDate: '2026-12-20', postingDate: '2027-01-01', status: 'posted' });
    const [entry] = await w.db.select({ date: journalEntries.date }).from(journalEntries).where(eq(journalEntries.id, bill.journalEntryId));
    expect(entry!.date).toBe('2027-01-01');
    expect(await trialBalance(w.db, '2026-04-01', '2026-12-31')).toEqual(before);
  });

  it('a draft whose posting month is locked is refused at submit', async () => {
    const b = await ok(await go(w.accountant, 'POST', '/api/purchase-bills', billBody('PD-5', { billDate: '2027-01-03' })), 201);
    await ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: b.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
    await ok(await go(w.owner, 'POST', '/api/periods/2027-01/lock'));
    const res = await go(w.accountant, 'POST', `/api/purchase-bills/${b.id}/submit`);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'PERIOD_LOCKED' });
    expect(res.json().message).toContain('1 Feb 2027');
    await ok(await go(w.owner, 'POST', '/api/periods/2027-01/unlock'));
  });

  it('input tax counts in the posting month', async () => {
    expect((await gstSummary(w.db, '2026-12')).input.totals.cgst).toBe(0);
    expect((await gstSummary(w.db, '2027-01')).input.totals.cgst).toBe(450_000);
  });

  it('TDS counts in the posting month as the date credited', async () => {
    const q3 = await tdsQuarter(w.db, '26-27', 3);
    const q4 = await tdsQuarter(w.db, '26-27', 4);
    const inQ = (q: typeof q3) => q.deductions.filter((r) => r.partyId === w.contractorId);
    expect(inQ(q3)).toHaveLength(0);
    expect(inQ(q4)).toHaveLength(1);
    expect(inQ(q4)[0]!.date).toBe('2027-01-01');
  });

  it("December's 2B line still matches", async () => {
    const file = JSON.stringify({
      data: {
        gstin: '23AAAFA1234B1Z9',
        rtnprd: '122026',
        gendt: '14-01-2027',
        docdata: {
          b2b: [{
            ctin: '23ABCDE1234F1Z5',
            trdnm: 'Ram Civil Works',
            inv: [{ inum: 'RCW/301', typ: 'R', dt: '20-12-2026', val: 59000, pos: '23', rev: 'N', itcavl: 'Y', items: [{ num: 1, rt: 18, txval: 50000, igst: 0, cgst: 4500, sgst: 4500, cess: 0 }] }],
          }],
        },
      },
    });
    await ok(await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file, fileName: 'GSTR2B_122026.json' }), 201);
    const { items } = await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-12'));
    expect(items.find((i: { invoiceNo: string }) => i.invoiceNo === 'RCW/301')).toMatchObject({ status: 'matched', billId: lateBillId });
  });
});
