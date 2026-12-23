import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postEntry, type PostLine } from '../accounting/posting.js';
import { postedBill, postedPayment } from '../bills/testing.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
let billId: string;

async function post(date: string, narration: string, lines: PostLine[]) {
  const id = crypto.randomUUID();
  await w.db.transaction((tx) =>
    postEntry(tx, { date, narration, sourceType: 'test', sourceId: id, prefix: 'JV', lines }, { id: w.owner.id, role: 'owner' }),
  );
}

/**
 * The plan's fixture: a supplier bill of ₹54,000, a payment of ₹20,000 and a debit note of ₹8,968;
 * a client with demands of ₹10,00,000 and ₹5,00,000 and receipts of ₹12,00,000.
 */
beforeAll(async () => {
  w = await billWorld();
  billId = await postedBill(w, w.contractorId, 'RC-54', '2026-12-01', 5_400_000);
  await postedPayment(w, w.contractorId, '2026-12-05', 2_000_000);
  const bill = (await call(w.app, w.accountant, 'GET', `/api/purchase-bills/${billId}`)).json();
  const dn = await call(w.app, w.accountant, 'POST', '/api/debit-notes', {
    billId, date: '2026-12-08', reason: 'Short supply', supplierNoteNo: 'RC-CN-54', supplierNoteDate: '2026-12-08',
    lines: [{ billLineId: bill.lines[0].id, taxablePaise: 896_800 }],
  });
  expect(dn.statusCode, dn.body).toBe(201);
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const r = await call(w.app, u, 'POST', `/api/debit-notes/${dn.json().id}/${action}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
  const A = w.A;
  await post('2026-11-01', 'Demand: plinth', [
    { accountId: A['1130']!, partyId: w.gstClientId, debitPaise: 100_000_000 },
    { accountId: A['4100']!, projectId: w.projectId, creditPaise: 100_000_000 },
  ]);
  await post('2026-11-20', 'Demand: slab', [
    { accountId: A['1130']!, partyId: w.gstClientId, debitPaise: 50_000_000 },
    { accountId: A['4100']!, projectId: w.projectId, creditPaise: 50_000_000 },
  ]);
  await post('2026-12-02', 'Receipt', [
    { accountId: A['1110']!, debitPaise: 120_000_000 },
    { accountId: A['1130']!, partyId: w.gstClientId, creditPaise: 120_000_000 },
  ]);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('party statement', () => {
  it('running balance', async () => {
    const res = await call(w.app, w.accountant, 'GET', `/api/parties/${w.contractorId}/statement?from=2026-12-01&to=2026-12-31`);
    expect(res.statusCode, res.body).toBe(200);
    const s = res.json();
    expect(s.party).toEqual({ id: w.contractorId, name: 'Ram Civil Works', type: 'contractor', phone: null });
    expect(s.openingPaise).toBe(0);
    expect(s.rows.map((r: { balancePaise: number }) => r.balancePaise)).toEqual([5_400_000, 3_400_000, 2_503_200]);
    expect(s.rows[0]).toMatchObject({ date: '2026-12-01', creditPaise: 5_400_000, debitPaise: 0 });
    expect(s.side).toBe('we_owe');
    expect(s.closingPaise).toBe(2_503_200);
    expect(s.open).toEqual([expect.objectContaining({ id: billId, outstandingPaise: 2_503_200, kind: 'purchase_bill' })]);

    const later = (await call(w.app, w.accountant, 'GET', `/api/parties/${w.contractorId}/statement?from=2026-12-06&to=2026-12-31`)).json();
    expect(later.openingPaise).toBe(3_400_000);
    expect(later.rows.map((r: { balancePaise: number }) => r.balancePaise)).toEqual([2_503_200]);
  });

  it('client statement uses debtor ledgers', async () => {
    const s = (await call(w.app, w.accountant, 'GET', `/api/parties/${w.gstClientId}/statement?from=2026-04-01&to=2026-12-31`)).json();
    expect(s.rows.map((r: { balancePaise: number }) => r.balancePaise)).toEqual([100_000_000, 150_000_000, 30_000_000]);
    expect(s.closingPaise).toBe(30_000_000);
    expect(s.side).toBe('they_owe');
  });

  it('a project narrows the lines', async () => {
    const s = (await call(w.app, w.accountant, 'GET', `/api/parties/${w.contractorId}/statement?from=2026-12-01&to=2026-12-31&projectId=${w.otherProjectId}`)).json();
    expect(s.rows).toEqual([]);
    expect(s.closingPaise).toBe(0);
  });

  it('retention held is shown apart from what is payable (M-7)', async () => {
    const retention = (await call(w.app, w.accountant, 'GET', '/api/accounts')).json().find((a: { code: string }) => a.code === '2150').id;
    await post('2026-12-10', 'RA bill retention', [
      { accountId: w.A['5100']!, projectId: w.projectId, debitPaise: 4_500_000 },
      { accountId: retention, partyId: w.contractorId, projectId: w.projectId, creditPaise: 4_500_000 },
    ]);
    const s = (await call(w.app, w.accountant, 'GET', `/api/parties/${w.contractorId}/statement?from=2026-12-01&to=2026-12-31`)).json();
    expect(s.closingPaise).toBe(2_503_200 + 4_500_000);
    expect(s.retentionHeldPaise).toBe(4_500_000);
    const client = (await call(w.app, w.accountant, 'GET', `/api/parties/${w.gstClientId}/statement?from=2026-04-01&to=2026-12-31`)).json();
    expect(client.retentionHeldPaise).toBe(0);
  });

  it('supervisor 403', async () => {
    const res = await call(w.app, w.supervisor, 'GET', `/api/parties/${w.contractorId}/statement?from=2026-12-01&to=2026-12-31`);
    expect(res.statusCode).toBe(403);
    const manager = await call(w.app, w.manager, 'GET', `/api/parties/${w.contractorId}/statement?from=2026-12-01&to=2026-12-31`);
    expect(manager.statusCode).toBe(200);
  });
});
