import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, ilike } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { agingBuckets, openBills } from '../analytics/outstanding.js';
import { openPayables } from '../bills/payables.js';
import { accounts, journalEntries } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { gstr1Summary } from '../gst/outward.js';
import { gstSummary } from '../reports/gst-summary.js';
import { trialBalance } from '../reports/trial-balance.js';
import { attachReceipt, billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 11, 1.1: the opening balances, one journal on the start date. Names are fictional. */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

interface World extends BillWorld {
  bank: string;
  verma: string;
  partner: string;
  capital: string;
}

async function world(): Promise<World> {
  const w = await billWorld();
  const group = await systemAccount(w.db, '1120');
  const [bank] = await w.db
    .insert(accounts)
    .values({ code: '1121', name: 'HDFC Bank ••4321 (fictional)', kind: 'asset', parentId: group.id, isCashBank: true })
    .returning({ id: accounts.id });
  const [verma] = await w.db.insert(parties).values({ type: 'vendor', name: 'Verma Traders (fictional)', stateCode: '23' }).returning({ id: parties.id });
  const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mrs A. Sharma (fictional)', profitShareBps: 10_000 }), 201);
  const [capital] = await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, 'Mrs A. Sharma (fictional) Capital'));
  return { ...w, bank: bank!.id, verma: verma!.id, partner: partner.id, capital: capital!.id };
}

const create = (w: World, asOf: string, user: Signed = w.accountant, requestId: string = randomUUID()) =>
  call(w.app, user, 'POST', '/api/opening-balances', { asOf, requestId });

async function putSection(w: World, id: string, section: string, rows: unknown[], user: Signed = w.accountant) {
  const current = ok(await call(w.app, user, 'GET', '/api/opening-balances/current'));
  return call(w.app, user, 'PUT', `/api/opening-balances/${id}/sections/${section}`, { rows, expectedRevision: current.opening.updatedAt });
}

/** Bank ₹1,40,000 Dr; Verma Traders' old bill OLD-17 of 1 Nov ₹40,000 Cr; the partner's capital ₹1,00,000 Cr. */
async function fillBalanced(w: World, id: string) {
  ok(await putSection(w, id, 'cash_bank', [{ accountId: w.bank, debitPaise: 14_000_000 }]));
  ok(await putSection(w, id, 'party_dues', [{ partyId: w.verma, creditPaise: 4_000_000, docNo: 'OLD-17', docDate: '2026-11-01', ref: { kind: 'bill' } }]));
  ok(await putSection(w, id, 'partners', [{ partyId: w.partner, creditPaise: 10_000_000, ref: { ledger: 'capital' } }]));
}

async function approve(w: World, id: string) {
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/opening-balances/${id}/${action}`));
  }
}

async function postedBill(w: World, partyId: string, billNo: string, billDate: string, ratePaise: number) {
  const res = await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
    partyId, billNo, billDate, projectId: w.projectId, placeOfSupply: '23', openGrnNote: 'Direct purchase',
    lines: [{ description: 'Cement', accountId: w.A['5100'], qty: '1', unit: 'bag', ratePaise, gstBps: 0 }],
  });
  const id: string = ok(res, 201).id;
  ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/purchase-bills/${id}/${action}`));
  }
  return id;
}

async function postedPayment(w: World, partyId: string, amount: number, date: string, bank: string) {
  const v = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
    type: 'payment', date, narration: 'Payment to Verma Traders (fictional)',
    lines: [{ accountId: w.A['2110'], partyId, debitPaise: amount }, { accountId: bank, creditPaise: amount }],
  }), 201);
  await attachReceipt(w, v.id);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/vouchers/${v.id}/${action}`));
  }
  return v.id as string;
}

describe('an opening with an old bill', () => {
  let w: World;
  let openingId: string;
  let firstRequest: string;
  beforeAll(async () => {
    w = await world();
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('retry returns the first draft', async () => {
    const requestId = (firstRequest = randomUUID());
    const first = ok(await create(w, '2026-12-01', w.accountant, requestId), 201);
    openingId = first.opening.id;
    expect(first.opening).toMatchObject({ status: 'draft', docNo: null, asOf: '2026-12-01' });
    const again = ok(await create(w, '2026-12-01', w.accountant, requestId), 200);
    expect(again.opening.id).toBe(openingId);
  });

  it('a changed retry is refused', async () => {
    const res = await create(w, '2026-11-30', w.accountant, firstRequest);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('OPENING_REQUEST_CHANGED');
  });

  it('a second live opening is refused', async () => {
    const res = await create(w, '2026-12-01');
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('OPENING_EXISTS');
  });

  it('supervisor gets 403', async () => {
    expect((await call(w.app, w.supervisor, 'GET', '/api/opening-balances/current')).statusCode).toBe(403);
    expect((await create(w, '2026-12-01', w.supervisor)).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'PUT', `/api/opening-balances/${openingId}/sections/cash_bank`, { rows: [], expectedRevision: new Date().toISOString() })).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', `/api/opening-balances/${openingId}/submit`)).statusCode).toBe(403);
  });

  it('an old bill needs its number and a date on or before the start date', async () => {
    const res = await putSection(w, openingId, 'party_dues', [{ partyId: w.verma, creditPaise: 4_000_000, docNo: 'OLD-18', docDate: '2026-12-02', ref: { kind: 'bill' } }]);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('OPENING_DUE_NEEDS_DOCUMENT');
  });

  it('a ledger that has its own section is refused under other ledgers', async () => {
    const res = await putSection(w, openingId, 'ledgers', [{ accountId: (await systemAccount(w.db, '1195')).id, projectId: w.projectId, debitPaise: 100 }]);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'OPENING_USE_SECTION' });
    expect(res.json().message).toContain('Opening stock');
  });

  it('a difference is refused, not parked', async () => {
    ok(await putSection(w, openingId, 'cash_bank', [{ accountId: w.bank, debitPaise: 10_000_000 }]));
    ok(await putSection(w, openingId, 'partners', [{ partyId: w.partner, creditPaise: 9_000_000, ref: { ledger: 'capital' } }]));
    const current = ok(await call(w.app, w.manager, 'GET', '/api/opening-balances/current'));
    expect(current.opening).toMatchObject({ debitPaise: 10_000_000, creditPaise: 9_000_000, differencePaise: 1_000_000 });
    const res = await call(w.app, w.accountant, 'POST', `/api/opening-balances/${openingId}/submit`);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('OPENING_NOT_BALANCED');
    expect(res.json().message).toContain('₹10,000');
    const parked = await w.db.select().from(accounts).where(ilike(accounts.name, '%opening balance difference%'));
    expect(parked).toEqual([]);
  });

  it('one journal on the start date, numbered on approval', async () => {
    await fillBalanced(w, openingId);
    const draft = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
    expect(draft.opening.docNo).toBeNull();
    expect(draft.opening.differencePaise).toBe(0);
    await approve(w, openingId);
    const posted = ok(await call(w.app, w.owner, 'GET', '/api/opening-balances/current'));
    expect(posted.opening).toMatchObject({ status: 'posted', docNo: 'OB/26-27/00001' });
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.id, posted.opening.journalEntryId));
    expect(entry).toMatchObject({ date: '2026-12-01', entryNo: 'OB/26-27/00001', sourceType: 'opening_balance' });
    const tb = await trialBalance(w.db, '2026-04-01', '2026-12-01');
    expect(tb.rows.find((r) => r.code === '2110')).toMatchObject({ creditPaise: 4_000_000 });
  });

  it("capital on the partner's own ledger", async () => {
    const tb = await trialBalance(w.db, '2026-04-01', '2026-12-01');
    const [capital] = await w.db.select().from(accounts).where(eq(accounts.id, w.capital));
    expect(capital!.code).toMatch(/^31\d\d$/);
    expect(tb.rows.find((r) => r.code === capital!.code)).toMatchObject({ creditPaise: 10_000_000 });
  });

  it('old vendor bill shows in bills to pay from its own date', async () => {
    const open = await openBills(w.db);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ docNo: 'OLD-17', date: '2026-11-01', outstandingPaise: 4_000_000, partyId: w.verma });
    const buckets = agingBuckets(open, '2026-12-10');
    expect(buckets.find((b) => b.label === '31-45 days')).toMatchObject({ paise: 4_000_000, count: 1 });
    expect((await openPayables(w.db, { partyId: w.verma })).map((o) => o.docNo)).toEqual(['OLD-17']);
  });

  it('no tax and nothing in GSTR-1', async () => {
    expect((await gstSummary(w.db, '2026-11')).input.totals.cgst).toBe(0);
    const r1 = await gstr1Summary(w.db, '2026-11');
    expect([...r1.b2b, ...r1.b2cl, ...r1.b2cs, ...r1.hsn]).toEqual([]);
    expect(r1.totals.invoiceCount).toBe(0);
  });

  it('a payment settles the old bill first', async () => {
    await postedBill(w, w.verma, 'NEW-5', '2026-12-05', 3_000_000);
    await postedPayment(w, w.verma, 4_000_000, '2026-12-06', w.bank);
    const open = await openBills(w.db);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ docNo: 'NEW-5', outstandingPaise: 3_000_000 });
  });

  it('cancel is refused once a payment has posted', async () => {
    const res = await call(w.app, w.owner, 'POST', `/api/opening-balances/${openingId}/cancel`, { comment: 'Wrong bank balance' });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('OPENING_IN_USE');
  });
});

describe('cancel and the start date', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('cancel reverses on the start date, until something else posts', async () => {
    const first = ok(await create(w, '2026-12-01'), 201).opening.id as string;
    await fillBalanced(w, first);
    await approve(w, first);
    ok(await call(w.app, w.owner, 'POST', `/api/opening-balances/${first}/cancel`, { comment: 'Wrong bank balance' }));
    const reversal = (await w.db.select().from(journalEntries)).find((e) => e.entryNo.startsWith('REV/'));
    expect(reversal).toMatchObject({ date: '2026-12-01', sourceType: 'opening_balance', sourceId: first });
    expect(ok(await call(w.app, w.owner, 'GET', '/api/opening-balances/current')).opening).toBeNull();

    const second = ok(await create(w, '2026-12-01'), 201).opening.id as string;
    await fillBalanced(w, second);
    await approve(w, second);
    await postedPayment(w, w.verma, 1_000_000, '2026-12-03', w.bank);
    const res = await call(w.app, w.owner, 'POST', `/api/opening-balances/${second}/cancel`, { comment: 'Wrong bank balance' });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('OPENING_IN_USE');
  });

  it('no entry may be dated before the start date', async () => {
    const { assertNoEarlierEntries } = await import('./openingBalances.js');
    await expect(assertNoEarlierEntries(w.db, '2026-12-10')).rejects.toMatchObject({ code: 'OPENING_AFTER_ENTRIES', status: 422 });
    await expect(assertNoEarlierEntries(w.db, '2026-12-01')).resolves.toBeUndefined();
  });
});

describe('a start date after entries, from the screen', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('a start date after today is refused', async () => {
    const res = await create(w, '2099-01-01');
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('DATE_IN_FUTURE');
  });

  it('a start date after a posted entry is refused', async () => {
    await postedBill(w, w.verma, 'B-1', '2026-12-02', 100_000);
    const res = await create(w, '2026-12-05');
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('OPENING_AFTER_ENTRIES');
    expect(res.json().message).toContain('2 Dec 2026');
    expect((await create(w, '2026-12-02')).statusCode).toBe(201);
  });
});
