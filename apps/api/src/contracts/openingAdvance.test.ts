import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { systemAccount } from '../accounting/accounts.js';
import { accounts } from '../db/schema/accounting.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor, postedRaBill, verifiedMeasurement } from '../test/workOrders.js';

/**
 * Pass 12, 4.3 (research C3; Pass 11 review M-5, second half): an advance paid to a contractor before
 * the ERP, in the posted opening, applied to a work order and recovered from its bills. Fictional names.
 */
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const refused = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
  return JSON.parse(res.body);
};

let w: BillWorld;
let bank: string;
let openingId: string;
let anil: string, babu: string, chhotu: string;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method as 'GET', path, body);

/** An issued order of 100 cum at ₹1,200 for `who` on the world's site, with its own advance if given. */
async function order(who: string, title: string, advance: { advancePaise?: number; advanceRecoveryBps?: number } = {}) {
  const card = ok(await go(w.accountant, 'POST', '/api/rate-cards', { contractorId: who, title: `${title} rates`, validFrom: '2026-11-01', items: [{ description: `${title} labour`, uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0 }] }), 201);
  const wo = ok(await go(w.accountant, 'POST', '/api/work-orders', { contractorId: who, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title, woDate: '2026-12-02', retentionBps: 0, items: [{ rateItemId: card.items[0].id, qty: '100' }], ...advance }), 201);
  ok(await go(w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  const issued = ok(await go(w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
  return { id: wo.id as string, itemId: issued.items[0].id as string };
}

const offered = (woId: string) => go(w.accountant, 'GET', `/api/work-orders/${woId}/opening-advances`);

beforeAll(async () => {
  w = await billWorld();
  const group = await systemAccount(w.db, '1120');
  const [b] = await w.db.insert(accounts).values({ code: '1121', name: 'HDFC Bank ••4321 (fictional)', kind: 'asset', parentId: group.id, isCashBank: true }).returning({ id: accounts.id });
  bank = b!.id;
  anil = await contractor(w, 'Anil Plaster Labour (fictional)', 'AAAPA1111A');
  babu = await contractor(w, 'Babu Masonry Labour (fictional)', 'AAAPB2222B');
  chhotu = await contractor(w, 'Chhotu Tiling Labour (fictional)', 'AAAPC3333C');
  openingId = ok(await go(w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-12-01', requestId: randomUUID() }), 201).opening.id;
  const current = ok(await go(w.accountant, 'GET', '/api/opening-balances/current'));
  ok(await go(w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/party_dues`, {
    rows: [
      { partyId: anil, projectId: w.projectId, debitPaise: 1_000_000, ref: { kind: 'advance_paid' } },
      { partyId: babu, projectId: w.projectId, debitPaise: 1_000_000, ref: { kind: 'advance_paid' } },
      { partyId: chhotu, projectId: w.projectId, debitPaise: 1_000_000, ref: { kind: 'advance_paid' } },
      { partyId: w.vendorId, creditPaise: 3_000_000, docNo: 'OLD-7', docDate: '2026-11-20', ref: { kind: 'bill' } },
    ],
    expectedRevision: current.opening.updatedAt,
  }));
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('an opening contractor advance applied to a work order (4.3)', () => {
  let anilOrder: { id: string; itemId: string };
  let anilRow: string;

  it('a draft opening offers nothing', async () => {
    anilOrder = await order(anil, 'Plaster, ground floor');
    expect(ok(await offered(anilOrder.id))).toEqual([]);
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      ok(await go(user, 'POST', `/api/opening-balances/${openingId}/${action}`, {}));
    }
    const rows = ok(await offered(anilOrder.id));
    expect(rows).toEqual([expect.objectContaining({ amountPaise: 1_000_000, appliedPaise: 0, leftPaise: 1_000_000, projectId: w.projectId })]);
    anilRow = rows[0].openingRowId;
  });

  it('an opening advance of ₹10,000 applied to a work order is recovered on its first bills and not offered again', async () => {
    // The order's own recovery share is 0, so the share is given (50%; 10% when left out).
    const applied = ok(await go(w.accountant, 'POST', `/api/work-orders/${anilOrder.id}/opening-advance`, { openingRowId: anilRow, amountPaise: 1_000_000, recoveryBps: 5000 }), 201);
    expect(applied.payable).toMatchObject({ agreedPaise: 1_000_000, paidPaise: 1_000_000, unlinkedPaise: 0 });
    expect(ok(await offered(anilOrder.id))).toEqual([]);
    // 10 cum at ₹1,200 is ₹12,000; half of it would be ₹6,000, so ₹6,000 now and ₹4,000 on the next bill.
    await verifiedMeasurement(w, anilOrder, today, '10');
    const first = await postedRaBill(w, anilOrder.id, today);
    expect(first.advanceRecoveryPaise).toBe(600_000);
    await verifiedMeasurement(w, anilOrder, today, '20');
    const second = await postedRaBill(w, anilOrder.id, today);
    expect(second.advanceRecoveryPaise).toBe(400_000);
    await verifiedMeasurement(w, anilOrder, today, '5');
    const third = await postedRaBill(w, anilOrder.id, today);
    expect(third.advanceRecoveryPaise).toBe(0);
    const wo = ok(await go(w.accountant, 'GET', `/api/work-orders/${anilOrder.id}`));
    expect(wo).toMatchObject({ advanceRecoveredPaise: 1_000_000, advanceOutstandingPaise: 0, openingAdvanceAppliedPaise: 1_000_000 });
  });

  it('removing it after a recovery is refused', async () => {
    const wo = ok(await go(w.accountant, 'GET', `/api/work-orders/${anilOrder.id}`));
    refused(await go(w.owner, 'DELETE', `/api/work-orders/${anilOrder.id}/opening-advance/${wo.openingAdvances[0].id}`), 409, 'OPENING_ADVANCE_RECOVERED');
  });

  it('Pay advance refuses while the opening advance is not applied, and works after', async () => {
    const o = await order(babu, 'Brickwork, first floor', { advancePaise: 500_000, advanceRecoveryBps: 1000 });
    const pay = { date: today, cashBankAccountId: bank };
    refused(await go(w.accountant, 'POST', `/api/work-orders/${o.id}/pay-advance`, pay), 409, 'ADVANCE_UNLINKED');
    const [row] = ok(await offered(o.id));
    ok(await go(w.accountant, 'POST', `/api/work-orders/${o.id}/opening-advance`, { openingRowId: row.openingRowId, amountPaise: 1_000_000 }), 201);
    expect(ok(await go(w.accountant, 'GET', `/api/work-orders/${o.id}/advance-payable`))).toMatchObject({ agreedPaise: 1_500_000, paidPaise: 1_000_000, payNowPaise: 500_000, unlinkedPaise: 0 });
    const v = ok(await go(w.accountant, 'POST', `/api/work-orders/${o.id}/pay-advance`, pay), 201);
    expect(v).toMatchObject({ status: 'draft', type: 'payment' });
  });

  it('more than is left is refused; a row of another contractor is refused; a manager cannot apply', async () => {
    const o = await order(chhotu, 'Tiling, kitchen');
    const [row] = ok(await offered(o.id));
    refused(await go(w.accountant, 'POST', `/api/work-orders/${o.id}/opening-advance`, { openingRowId: row.openingRowId, amountPaise: 1_000_001, recoveryBps: 1000 }), 422, 'OPENING_ADVANCE_MORE_THAN_LEFT');
    expect((await go(w.manager, 'POST', `/api/work-orders/${o.id}/opening-advance`, { openingRowId: row.openingRowId, amountPaise: 100, recoveryBps: 1000 })).statusCode).toBe(403);
    ok(await go(w.accountant, 'POST', `/api/work-orders/${o.id}/opening-advance`, { openingRowId: row.openingRowId, amountPaise: 600_000, recoveryBps: 1000 }), 201);
    const r = refused(await go(w.accountant, 'POST', `/api/work-orders/${o.id}/opening-advance`, { openingRowId: row.openingRowId, amountPaise: 500_000, recoveryBps: 1000 }), 422, 'OPENING_ADVANCE_MORE_THAN_LEFT');
    expect(r.message).toContain('₹4,000');
    refused(await go(w.accountant, 'POST', `/api/work-orders/${o.id}/opening-advance`, { openingRowId: anilRow, amountPaise: 100, recoveryBps: 1000 }), 422, 'ADVANCE_LINK_NOT_ADVANCE');
    // Nothing recovered yet: the owner can take it off, and it is offered again.
    const wo = ok(await go(w.accountant, 'GET', `/api/work-orders/${o.id}`));
    ok(await go(w.owner, 'DELETE', `/api/work-orders/${o.id}/opening-advance/${wo.openingAdvances[0].id}`));
    expect(ok(await offered(o.id))[0]).toMatchObject({ leftPaise: 1_000_000 });
  });

  it('an order not yet issued cannot take one', async () => {
    const card = ok(await go(w.accountant, 'POST', '/api/rate-cards', { contractorId: chhotu, title: 'Draft rates', validFrom: '2026-11-01', items: [{ description: 'Tiling', uom: 'sqft', measureType: 'area', ratePaise: 2_000, gstBps: 0 }] }), 201);
    const draft = ok(await go(w.accountant, 'POST', '/api/work-orders', { contractorId: chhotu, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Draft', woDate: today, retentionBps: 0, items: [{ rateItemId: card.items[0].id, qty: '10' }] }), 201);
    const [row] = ok(await offered(draft.id));
    refused(await go(w.accountant, 'POST', `/api/work-orders/${draft.id}/opening-advance`, { openingRowId: row.openingRowId, amountPaise: 100, recoveryBps: 1000 }), 409, 'ADVANCE_NOT_ISSUED');
  });
});
