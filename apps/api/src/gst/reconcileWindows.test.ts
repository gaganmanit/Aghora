import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

// Code check 14 Dec, M-2 to M-4: GSTR-2B reconciliation across months and financial years.
let w: BillWorld | undefined;
const go = (actor: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w!.app, actor, method, url, payload);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const GSTIN = '27ABCDE1234F1Z5';
async function postedBill(billNo: string, billDate: string) {
  const bill = ok(await go(w!.accountant, 'POST', '/api/purchase-bills', {
    partyId: w!.mhVendorId, billNo, billDate, projectId: w!.projectId, placeOfSupply: '27',
    lines: [{ description: 'Fictional window material', hsnSac: '2523', accountId: w!.A['5100'], qty: '1', unit: 'nos', ratePaise: 100_000, gstBps: 1800 }],
  }), 201);
  ok(await upload(w!.app, w!.accountant, { docType: 'purchase_bill', docId: bill.id }, { filename: 'fictional-bill.jpg', content: SAMPLE.jpeg }), 201);
  for (const [actor, step] of [[w!.accountant, 'submit'], [w!.manager, 'verify'], [w!.owner, 'approve']] as const) {
    ok(await go(actor, 'POST', `/api/purchase-bills/${bill.id}/${step}`, {}));
  }
  return bill.id as string;
}
/** A one-invoice GSTR-2B download; `dt` is dd-mm-yyyy. */
async function imported(period: string, inum: string, dt: string) {
  const content = JSON.stringify({ data: {
    gstin: '23AAAFA1234B1Z9', rtnprd: period.slice(5) + period.slice(0, 4), gendt: '14-12-2026',
    docdata: { b2b: [{ ctin: GSTIN, trdnm: 'Fictional window supplier', inv: [{
      inum, typ: 'R', dt, pos: '23', rev: 'N', itcavl: 'Y', val: 1180,
      items: [{ num: 1, rt: 18, txval: 1000, cgst: 0, sgst: 0, igst: 180, cess: 0 }],
    }] }] },
  } });
  ok(await go(w!.accountant, 'POST', '/api/gst/gstr2b/import', { content, fileName: 'fictional-2b.json' }), 201);
  return ok(await go(w!.accountant, 'GET', `/api/gst/reconciliation?period=${period}`));
}
const reconcile = async (period: string) => {
  ok(await go(w!.accountant, 'POST', '/api/gst/reconcile', { period }));
  return ok(await go(w!.accountant, 'GET', `/api/gst/reconciliation?period=${period}`));
};
const statusOf = (recon: { items: Array<{ billId?: string | null; status: string }> }, billId: string) =>
  recon.items.filter((i) => i.billId === billId).map((i) => i.status);

beforeEach(async () => { w = await billWorld(); }, 60_000);
afterEach(async () => { await w?.ctx.close(); w = undefined; });

describe('GSTR-2B reconciliation windows', () => {
  it("does not call a bill missing in 2B when a later month's current 2B import carries it, before that month is reconciled again", async () => {
    // December's 2B is imported (and reconciled) before the November bill is booked.
    const december = await imported('2026-12', 'FIC-LATE-1', '10-11-2026');
    expect(december.items.map((i: { status: string }) => i.status)).toEqual(['missing_in_books']);
    const billId = await postedBill('FIC-LATE-1', '2026-11-10');
    expect(statusOf(await reconcile('2026-11'), billId)).toEqual([]);
    expect(statusOf(await reconcile('2026-12'), billId)).toEqual(['matched']);
  });

  it('matches the same invoice number across the 31 March / 1 April boundary as a date difference', async () => {
    const billId = await postedBill('FIC-FY-9', '2026-03-31');
    const april = await imported('2026-04', 'FIC-FY-9', '01-04-2026');
    expect(statusOf(april, billId)).toEqual(['date_mismatch']);
    expect(april.items.filter((i: { status: string }) => i.status === 'missing_in_books')).toEqual([]);
    expect(statusOf(await reconcile('2026-03'), billId)).toEqual([]);
  });

  it('does not match the same invoice number a year apart, and reads only this and the previous financial year', async () => {
    await postedBill('FIC-OLD-1', '2025-04-05');
    const recon = await imported('2026-04', 'FIC-OLD-1', '05-04-2026');
    expect(recon.items.map((i: { status: string }) => i.status)).toEqual(['missing_in_books']);
    const veryOld = await postedBill('FIC-ANCIENT', '2024-06-01');
    const later = await imported('2026-12', 'FIC-ANCIENT', '01-06-2024');
    expect(statusOf(later, veryOld)).toEqual([]);
    expect(later.items.map((i: { status: string }) => i.status)).toEqual(['missing_in_books']);
  });
});
