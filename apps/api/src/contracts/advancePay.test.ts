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
    expect(ok(await payable())).toEqual({ agreedPaise: 5_000_000, paidPaise: 0, waitingPaise: 0, payNowPaise: 5_000_000 });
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
    expect(ok(await payable())).toEqual({ agreedPaise: 5_000_000, paidPaise: 0, waitingPaise: 5_000_000, payNowPaise: 0 });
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
    expect(ok(await payable())).toEqual({ agreedPaise: 5_000_000, paidPaise: 5_000_000, waitingPaise: 0, payNowPaise: 0 });
    expect(ok(await pay(), 409).code).toBe('NOTHING_LEFT_TO_PAY');
  });

  it('supervisor cannot pay', async () => {
    expect((await pay({}, w.supervisor)).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'GET', `/api/work-orders/${woId}/advance-payable`)).statusCode).toBe(403);
    expect((await pay({}, w.manager)).statusCode).toBe(403);
  });
});
