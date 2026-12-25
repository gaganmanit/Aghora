import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { openBills } from '../analytics/outstanding.js';
import { accounts, journalEntries } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder, verifiedMeasurement } from '../test/workOrders.js';

/**
 * Pass 11 review C-1: once the opening is posted, nothing dated before its start day posts, apart
 * from the opening itself and its reversal. A late bill posts on the start day with its own date
 * kept, and a bill already in the opening's party dues is refused. Names are fictional.
 */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

let w: BillWorld;
let bank: string;
let verma: string;
let mistri: string;
let openingId: string;
const A: Record<string, string> = {};

async function chain(path: string, id: string) {
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const res = await call(w.app, user, 'POST', `/api/${path}/${id}/${action}`, {});
    if (res.statusCode !== 200) return res;
  }
  return null;
}

const bill = (billNo: string, billDate: string, postingDate?: string) =>
  call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
    partyId: verma, billNo, billDate, ...(postingDate ? { postingDate } : {}), projectId: w.projectId, placeOfSupply: '23', openGrnNote: 'Direct purchase',
    lines: [{ description: 'Cement', accountId: w.A['5100'], qty: '1', unit: 'bag', ratePaise: 500_000, gstBps: 0 }],
  });

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1160', '2110', '5500']) A[code] = (await systemAccount(w.db, code)).id;
  const group = await systemAccount(w.db, '1120');
  const [b] = await w.db
    .insert(accounts)
    .values({ code: '1121', name: 'HDFC Bank ••4321 (fictional)', kind: 'asset', parentId: group.id, isCashBank: true })
    .returning({ id: accounts.id });
  bank = b!.id;
  const [v] = await w.db.insert(parties).values({ type: 'vendor', name: 'Verma Traders (fictional)', stateCode: '23' }).returning({ id: parties.id });
  verma = v!.id;
  mistri = await contractor(w, 'Ramesh Mistri (fictional)', 'ABCPR1234K');
  const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mrs A. Sharma (fictional)', profitShareBps: 10_000 }), 201);
  // The work order and its measurement post nothing; the RA bill comes after the opening.
  const wo = await issuedWorkOrder(w, mistri, 'Brickwork', { woDate: '2026-11-10' });
  await verifiedMeasurement(w, wo, '2026-11-18', '10');
  (w as BillWorld & { wo?: string }).wo = wo.id;

  openingId = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-12-01', requestId: randomUUID() }), 201).opening.id;
  const put = async (section: string, rows: unknown[]) => {
    const current = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
    ok(await call(w.app, w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/${section}`, { rows, expectedRevision: current.opening.updatedAt }));
  };
  // Bank ₹1,90,000; Verma's OLD-17 of 1 Nov ₹40,000; the mistri's RA-OLD-3 of 5 Nov ₹50,000; capital ₹1,00,000.
  await put('cash_bank', [{ accountId: bank, debitPaise: 19_000_000 }]);
  await put('party_dues', [
    { partyId: verma, creditPaise: 4_000_000, docNo: 'OLD-17', docDate: '2026-11-01', ref: { kind: 'bill' } },
    { partyId: mistri, creditPaise: 5_000_000, docNo: 'RA-OLD-3', docDate: '2026-11-05', ref: { kind: 'bill' } },
  ]);
  await put('partners', [{ partyId: partner.id, creditPaise: 10_000_000, ref: { ledger: 'capital' } }]);
  expect(await chain('opening-balances', openingId)).toBeNull();
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('after the opening is posted', () => {
  it("a supplier bill already in the opening's party dues is refused", async () => {
    const res = await bill('old 17', '2026-11-01', '2026-12-01');
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: 'BILL_IN_OPENING' });
    expect(res.json().message).toContain('OB/26-27/00001');
  });

  it('a late bill dated before the start day is refused without a posting date', async () => {
    const res = await bill('OLD-18', '2026-11-05');
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'BEFORE_OPENING' });
    expect(res.json().message).toContain('1 Dec 2026');
  });

  it('the first open day of a date before the opening is the start day, and says why', async () => {
    const first = ok(await call(w.app, w.accountant, 'GET', '/api/periods/first-open?date=2026-11-05'));
    expect(first).toMatchObject({ date: '2026-12-01', reason: 'opening', openingAsOf: '2026-12-01' });
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/periods/first-open?date=2026-12-03'))).toMatchObject({ date: '2026-12-03', reason: null });
  });

  it('a late bill posts on the start day, keeping its bill date', async () => {
    const created = ok(await bill('OLD-18', '2026-11-05', '2026-12-01'), 201);
    ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: created.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
    expect(await chain('purchase-bills', created.id)).toBeNull();
    const after = ok(await call(w.app, w.accountant, 'GET', `/api/purchase-bills/${created.id}`));
    expect(after).toMatchObject({ billDate: '2026-11-05', postingDate: '2026-12-01', status: 'posted' });
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.id, after.journalEntryId));
    expect(entry!.date).toBe('2026-12-01');
  });

  it("Verma's payables hold the opening's OLD-17 once", async () => {
    const open = (await openBills(w.db)).filter((b) => b.partyId === verma);
    expect(open.filter((b) => b.docNo === 'OLD-17')).toHaveLength(1);
    expect(open.find((b) => b.docNo === 'OLD-17')).toMatchObject({ outstandingPaise: 4_000_000 });
  });

  it('a payment dated before the start day is refused when it would post', async () => {
    const v = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'payment', date: '2026-11-20', narration: 'Payment to Verma Traders (fictional)',
      lines: [{ accountId: A['2110'], partyId: verma, debitPaise: 1_000_000 }, { accountId: bank, creditPaise: 1_000_000 }],
    }), 201);
    await attachReceipt(w, v.id);
    const refused = await chain('vouchers', v.id);
    expect(refused?.statusCode, refused?.body).toBe(422);
    expect(refused!.json()).toMatchObject({ code: 'BEFORE_OPENING' });
    expect(refused!.json().message).toBe('The books start on 1 Dec 2026. Anything before that is in the opening balances. Date this on 1 Dec 2026 or later.');
  });

  it('a site spend dated before the start day is refused when it would post', async () => {
    const e = ok(await call(w.app, w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-11-25', kind: 'spend', accountId: A['5500'], amountPaise: 120_000, note: 'Diesel for the mixer' }), 201);
    ok(await upload(w.app, w.supervisor, { docType: 'site_cash', docId: e.id }, { filename: 'bill.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/site-cash/${e.id}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/site-cash/${e.id}/verify`, {}));
    const res = await call(w.app, w.accountant, 'POST', `/api/site-cash/${e.id}/approve`, {});
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'BEFORE_OPENING' });
  });

  it("an RA bill whose contractor's bill number is in the opening is refused", async () => {
    const wo = (w as BillWorld & { wo?: string }).wo!;
    const res = await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo, billDate: '2026-11-20', postingDate: '2026-12-01', contractorBillNo: 'RA-OLD-3', deductions: [] });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: 'BILL_IN_OPENING' });
  });

  it('an RA bill dated before the start day posts on the start day, keeping its bill date', async () => {
    const wo = (w as BillWorld & { wo?: string }).wo!;
    const refused = await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo, billDate: '2026-11-20', deductions: [] });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json()).toMatchObject({ code: 'BEFORE_OPENING' });
    const ra = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo, billDate: '2026-11-20', postingDate: '2026-12-01', deductions: [] }), 201);
    expect(await chain('ra-bills', ra.id)).toBeNull();
    const after = ok(await call(w.app, w.accountant, 'GET', `/api/ra-bills/${ra.id}`));
    expect(after).toMatchObject({ billDate: '2026-11-20', postingDate: '2026-12-01', status: 'posted' });
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.id, after.journalEntryId));
    expect(entry!.date).toBe('2026-12-01');
  });

  it('no entry other than the opening is dated before the start day', async () => {
    const early = (await w.db.select().from(journalEntries)).filter((e) => e.date < '2026-12-01');
    expect(early).toEqual([]);
  });
});

describe("when the opening's own month is locked (re-review nit)", () => {
  it('a late bill is told the real start day and the first open day', async () => {
    ok(await call(w.app, w.owner, 'POST', '/api/periods/2026-12/lock'));
    const message = 'The books start on 1 Dec 2026, but that month is locked. Post this bill on 1 Jan 2027; its bill date stays as written.';
    const res = await bill('OLD-19', '2026-11-06');
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'BEFORE_OPENING', message });
    const wo = (w as BillWorld & { wo?: string }).wo!;
    const ra = await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo, billDate: '2026-11-21', deductions: [] });
    expect(ra.statusCode, ra.body).toBe(422);
    expect(ra.json()).toMatchObject({ code: 'BEFORE_OPENING', message });
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/periods/first-open?date=2026-11-06'))).toEqual({ date: '2027-01-01', reason: 'opening', openingAsOf: '2026-12-01' });
  });
});
