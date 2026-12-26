import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { attachReceipt, billWorld, call, entryLines, type BillWorld } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';
import { systemAccount } from '../accounting/accounts.js';

/** Pass 9, 3.4: the agreed mobilisation advance is paid from the work order, on 1140. */
let w: BillWorld;
let verma: string;
let woId: string;
let woNo: string;
const DATE = '2026-12-10';
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const pay = (body: Record<string, unknown> = {}, actor = w.accountant) =>
  call(w.app, actor, 'POST', `/api/work-orders/${woId}/pay-advance`, { date: DATE, cashBankAccountId: w.A['1110'], ...body });
const payable = () => call(w.app, w.accountant, 'GET', `/api/work-orders/${woId}/advance-payable`);

beforeAll(async () => {
  w = await billWorld();
  w.A['1140'] = (await systemAccount(w.db, '1140')).id;
  verma = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
  const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId: verma, title: 'Fictional rates', validFrom: '2026-11-01',
    items: [{ description: 'Fictional RCC labour', uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0 }],
  }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId: verma, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Fictional RCC frame', woDate: '2026-12-01',
    retentionBps: 500, advancePaise: 5_000_000, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0].id, qty: '100' }],
  }), 201);
  woId = wo.id;
  // Not yet issued: nothing can be paid.
  expect(ok(await pay(), 409).code).toBe('ADVANCE_NOT_ISSUED');
  ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${woId}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${woId}/verify`, {}));
  woNo = ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${woId}/approve`, {})).docNo;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('pay the agreed advance', () => {
  let voucherId: string;

  it('drafts the agreed advance on 1140', async () => {
    expect(ok(await payable())).toEqual({ agreedPaise: 5_000_000, paidPaise: 0, waitingPaise: 0, payNowPaise: 5_000_000, unlinkedPaise: 0 });
    expect(ok(await pay({ amountPaise: 5_000_001 }), 422)).toMatchObject({ code: 'PAY_MORE_THAN_DUE', message: ERROR_MESSAGES.ADVANCE_MORE_THAN_DUE('₹50,000') });
    const v = ok(await pay(), 201);
    voucherId = v.id;
    expect(v).toMatchObject({ type: 'payment', status: 'draft', narration: `Advance against ${woNo}`, payableKind: 'work_order_advance', payableId: woId, projectId: w.projectId });
    const advance = v.lines.find((l: { accountId: string }) => l.accountId === w.A['1140']);
    expect(advance).toMatchObject({ debitPaise: 5_000_000, partyId: verma, projectId: w.projectId });
    expect(v.lines.find((l: { accountId: string }) => l.accountId === w.A['1110'])).toMatchObject({ creditPaise: 5_000_000 });
    // Group 1's cash limit: ₹50,000 in cash to one person in a day warns.
    expect(v.cashWarnings).toEqual([expect.objectContaining({ kind: 'payment', partyId: verma, totalPaise: 5_000_000 })]);
  });

  it('second press while it waits', async () => {
    expect(ok(await payable())).toEqual({ agreedPaise: 5_000_000, paidPaise: 0, waitingPaise: 5_000_000, payNowPaise: 0, unlinkedPaise: 0 });
    expect(ok(await pay(), 409)).toMatchObject({ code: 'NOTHING_LEFT_TO_PAY', message: ERROR_MESSAGES.ADVANCE_NOTHING_LEFT });
  });

  it('after posting the order shows it paid', async () => {
    await attachReceipt(w, voucherId);
    for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, u, 'POST', `/api/vouchers/${voucherId}/${action}`, {}));
    const posted = ok(await call(w.app, w.accountant, 'GET', `/api/vouchers/${voucherId}`));
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines.find((l) => l.code === '1140')).toMatchObject({ debit: 5_000_000, partyId: verma, projectId: w.projectId });
    const wo = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${woId}`));
    expect(wo.advancePaidPaise).toBe(5_000_000);
    expect(wo.advanceRecoveredPaise).toBe(0);
    expect(ok(await payable())).toEqual({ agreedPaise: 5_000_000, paidPaise: 5_000_000, waitingPaise: 0, payNowPaise: 0, unlinkedPaise: 0 });
    expect(ok(await pay(), 409).code).toBe('NOTHING_LEFT_TO_PAY');
  });

  it('supervisor cannot pay', async () => {
    expect((await pay({}, w.supervisor)).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'GET', `/api/work-orders/${woId}/advance-payable`)).statusCode).toBe(403);
    expect((await pay({}, w.manager)).statusCode).toBe(403);
  });
});

// Review I-1: "paid" is per work order (its own linked advance payments, less their reversals),
// not the contractor's whole 1140 balance on the site.
describe('two orders for one contractor on one site', () => {
  async function issuedWithAdvance(title: string, advancePaise: number) {
    const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
      contractorId: verma, title: `${title} rates`, validFrom: '2026-11-01',
      items: [{ description: `${title} labour`, uom: 'sqm', measureType: 'area', ratePaise: 30_000, gstBps: 0 }],
    }), 201);
    const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
      contractorId: verma, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title, woDate: '2026-12-01',
      retentionBps: 500, advancePaise, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0].id, qty: '500' }],
    }), 201);
    ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
    ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
    return wo.id as string;
  }
  const payableOf = (id: string) => call(w.app, w.accountant, 'GET', `/api/work-orders/${id}/advance-payable`);
  const payOn = (id: string, body: Record<string, unknown> = {}) => call(w.app, w.accountant, 'POST', `/api/work-orders/${id}/pay-advance`, { date: DATE, cashBankAccountId: w.A['1110'], ...body });
  async function post(voucherId: string) {
    await attachReceipt(w, voucherId);
    for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, u, 'POST', `/api/vouchers/${voucherId}/${action}`, {}));
  }

  it('the RCC advance already paid does not count against the plaster order', async () => {
    // The first describe paid and posted the RCC order's ₹50,000 advance.
    const plaster = await issuedWithAdvance('Fictional plaster', 3_000_000);
    expect(ok(await payableOf(plaster))).toMatchObject({ agreedPaise: 3_000_000, paidPaise: 0, waitingPaise: 0, payNowPaise: 3_000_000 });
    const v = ok(await payOn(plaster), 201);
    await post(v.id);
    expect(ok(await payableOf(plaster))).toMatchObject({ paidPaise: 3_000_000, payNowPaise: 0 });
    // The RCC order is unchanged by the plaster advance.
    expect(ok(await payable())).toMatchObject({ agreedPaise: 5_000_000, paidPaise: 5_000_000, payNowPaise: 0 });
  });

  it('a larger second advance is offered in full', async () => {
    const tiling = await issuedWithAdvance('Fictional tiling', 8_000_000);
    expect(ok(await payableOf(tiling))).toMatchObject({ agreedPaise: 8_000_000, paidPaise: 0, payNowPaise: 8_000_000 });
  });

  it('a hand journal crediting 1140 for the contractor does not reopen the agreed advance', async () => {
    const j = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'journal', date: DATE, narration: 'Fictional advance set off against a debit note', projectId: w.projectId,
      lines: [
        { accountId: w.A['2110'], partyId: verma, projectId: w.projectId, debitPaise: 1_000_000 },
        { accountId: w.A['1140'], partyId: verma, projectId: w.projectId, creditPaise: 1_000_000 },
      ],
    }), 201);
    await post(j.id);
    expect(ok(await payable())).toMatchObject({ paidPaise: 5_000_000, payNowPaise: 0 });
  });

  it('an advance paid the old way, with no order, is shown as not linked', async () => {
    const v = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'payment', date: DATE, narration: 'Fictional advance paid before Pay advance', projectId: w.projectId,
      lines: [
        { accountId: w.A['1140'], partyId: verma, projectId: w.projectId, debitPaise: 2_000_000 },
        { accountId: w.A['1110'], creditPaise: 2_000_000 },
      ],
    }), 201);
    await post(v.id);
    // ₹20,000 paid less the ₹10,000 journal set-off above; Pay now is unchanged.
    expect(ok(await payable())).toMatchObject({ paidPaise: 5_000_000, payNowPaise: 0, unlinkedPaise: 1_000_000 });
  });
});

