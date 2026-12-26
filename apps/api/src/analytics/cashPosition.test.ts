import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postEntry, type PostLine } from '../accounting/posting.js';
import { systemAccount } from '../accounting/accounts.js';
import { bookingExtras, bookings } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, type BillWorld } from '../test/fixtures.js';
import { budgetVsActual } from './analytics.js';

// Pass 8, 4.7 (research AN2): client money in against money paid out, per project.
let w: BillWorld;
let site: string;
let bookingId: string;
let serial = 0;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
async function project() {
  return ok(await call(w.app, w.owner, 'POST', '/api/projects', { code: 'CP-' + ++serial, name: 'Fictional cash site ' + serial, type: 'turnkey', siteAddress: 'Fictional', stateCode: '23' }), 201).id as string;
}
async function post(path: string, id: string) {
  if (path === 'vouchers') await attachReceipt(w, id);
  ok(await call(w.app, w.accountant, 'POST', `/api/${path}/${id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/${path}/${id}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/${path}/${id}/approve`, {}));
}
async function booking(projectId: string, agreementValuePaise = 300_000_000) {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/CP/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-11-01', agreementDate: '2026-11-01', agreementValuePaise, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  return b!.id;
}
async function receipt(id: string, amountPaise: number) {
  const { voucherId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${id}/receipts`, { kind: 'payment', date: '2026-12-02', cashBankAccountId: w.A['1110'], amountPaise }), 201);
  await post('vouchers', voucherId);
}
async function journal(lines: PostLine[], sourceType = 'cash_position_fixture') {
  return w.db.transaction((tx) =>
    postEntry(tx, { date: '2026-12-03', narration: 'Fictional project payment', sourceType, sourceId: randomUUID(), prefix: 'JV', lines }, { id: w.owner.id, role: 'owner' }),
  );
}
const row = async (projectId: string) => (await budgetVsActual(w.db, { projectId, to: '2026-12-31' }))[0]!;

beforeAll(async () => {
  w = await billWorld();
  // Receipts here land in Cash in Hand above the cash receipt limit (Pass 9, 1.2), which is tested in vouchers/cashLimits.test.ts.
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  site = await project();
  bookingId = await booking(site);
  // ₹10,00,000 in from the client; ₹12,50,000 paid out for the site in two payments.
  await receipt(bookingId, 100_000_000);
  const material = (await systemAccount(w.db, '5100')).id;
  await journal([{ accountId: material, projectId: site, debitPaise: 75_000_000 }, { accountId: w.A['1110']!, creditPaise: 75_000_000 }]);
  await journal([{ accountId: material, projectId: site, debitPaise: 50_000_000 }, { accountId: w.A['1110']!, creditPaise: 50_000_000 }]);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('cash position per project', () => {
  it('we are funding', async () => {
    const r = await row(site);
    expect(r.clientReceivedPaise).toBe(100_000_000);
    expect(r.paidOutPaise).toBe(125_000_000);
    expect(r.cashPositionPaise).toBe(-25_000_000);
  });

  it('contra not counted', async () => {
    const before = await row(site);
    const imprest = (await systemAccount(w.db, '1160')).id;
    // Cash moved to the site imprest, tagged to the site: a transfer, not money spent.
    await journal([{ accountId: imprest, projectId: site, debitPaise: 5_000_000 }, { accountId: w.A['1110']!, creditPaise: 5_000_000 }], 'contra_voucher');
    expect((await row(site)).paidOutPaise).toBe(before.paidOutPaise);
  });

  it('agreed extra adds to contract value', async () => {
    const p = await project();
    const b = await booking(p, 300_000_000);
    const base = { bookingId: b, createdBy: w.accountant.id };
    await w.db.insert(bookingExtras).values([
      { ...base, extraNo: 1, description: 'Puja room in teak', amountPaise: 8_500_000, status: 'agreed', agreedAt: new Date(), agreedBy: w.manager.id },
      { ...base, extraNo: 2, description: 'Higher parapet', amountPaise: 2_000_000, status: 'proposed' },
    ]);
    const r = await row(p);
    expect(r.contractValuePaise).toBe(308_500_000);
    expect(r.extrasAgreedPaise).toBe(8_500_000);
  });

  it('a payment that is reversed is not paid out', async () => {
    const p = await project();
    const material = (await systemAccount(w.db, '5100')).id;
    const { reverseEntry } = await import('../accounting/posting.js');
    const e = await journal([{ accountId: material, projectId: p, debitPaise: 9_000_000 }, { accountId: w.A['1110']!, creditPaise: 9_000_000 }]);
    expect((await row(p)).paidOutPaise).toBe(9_000_000);
    await w.db.transaction((tx) => reverseEntry(tx, e.entryId, { date: '2026-12-04', reason: 'Fictional reversal' }, { id: w.owner.id, role: 'owner' }));
    expect((await row(p)).paidOutPaise).toBe(0);
  });

  it('a payment for two projects is shared between them (M-12)', async () => {
    const [p1, p2] = [await project(), await project()];
    const creditors = (await systemAccount(w.db, '2110')).id;
    const office = (await systemAccount(w.db, '5800')).id;
    // One payment settles ₹30,000 of P-1's bills, ₹20,000 of P-2's and ₹10,000 of office costs.
    await journal([
      { accountId: creditors, partyId: w.contractorId, projectId: p1, debitPaise: 3_000_000 },
      { accountId: creditors, partyId: w.contractorId, projectId: p2, debitPaise: 2_000_000 },
      { accountId: office, debitPaise: 1_000_000 },
      { accountId: w.A['1110']!, creditPaise: 6_000_000 },
    ]);
    expect((await row(p1)).paidOutPaise).toBe(3_000_000);
    expect((await row(p2)).paidOutPaise).toBe(2_000_000);
  });
});
