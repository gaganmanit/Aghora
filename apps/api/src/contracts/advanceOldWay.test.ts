import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { auditLog } from '../db/schema/documents.js';
import { vouchers } from '../db/schema/vouchers.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';

// Pass 9 re-review, the owner's ruling on advances paid the old way: Pay advance never offers the
// agreed advance again while the contractor has advances on the site paid without naming a work
// order. It refuses until the office links that payment to its work order (owner or accountant,
// audited, within the order's agreed advance).
let w: BillWorld;
let verma: string;
const DATE = '2026-12-10';
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const go = (user: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, user, method, url, body);
const payableOf = (id: string) => go(w.accountant, 'GET', `/api/work-orders/${id}/advance-payable`);
const payOn = (id: string) => go(w.accountant, 'POST', `/api/work-orders/${id}/pay-advance`, { date: DATE, cashBankAccountId: w.A['1110'] });
const link = (voucherId: string, workOrderId: string, who: Signed = w.accountant) => go(who, 'POST', `/api/vouchers/${voucherId}/link-work-order`, { workOrderId });

async function issuedWithAdvance(contractorId: string, title: string, advancePaise: number) {
  const card = ok(await go(w.accountant, 'POST', '/api/rate-cards', {
    contractorId, title: `${title} rates`, validFrom: '2026-11-01',
    items: [{ description: `${title} labour`, uom: 'sqm', measureType: 'area', ratePaise: 30_000, gstBps: 0 }],
  }), 201);
  const wo = ok(await go(w.accountant, 'POST', '/api/work-orders', {
    contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title, woDate: '2026-12-01',
    retentionBps: 500, advancePaise, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0].id, qty: '500' }],
  }), 201);
  ok(await go(w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
  return wo.id as string;
}
async function post(voucherId: string) {
  await attachReceipt(w, voucherId);
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await go(u, 'POST', `/api/vouchers/${voucherId}/${action}`, {}));
}
/** An advance paid the old way: an ordinary payment voucher, Dr 1140 for the contractor, naming no order. */
async function oldWayAdvance(contractorId: string, amountPaise: number) {
  const v = ok(await go(w.accountant, 'POST', '/api/vouchers', {
    type: 'payment', date: DATE, narration: 'Fictional advance paid before Pay advance', projectId: w.projectId,
    lines: [
      { accountId: w.A['1140'], partyId: contractorId, projectId: w.projectId, debitPaise: amountPaise },
      { accountId: w.A['1110'], creditPaise: amountPaise },
    ],
  }), 201);
  await post(v.id);
  return v.id as string;
}

beforeAll(async () => {
  w = await billWorld();
  w.A['1140'] = (await systemAccount(w.db, '1140')).id;
  verma = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('an advance paid the old way', () => {
  let rcc: string;
  let plaster: string;
  let old: string;

  beforeAll(async () => {
    rcc = await issuedWithAdvance(verma, 'Fictional RCC frame', 5_000_000);
    plaster = await issuedWithAdvance(verma, 'Fictional plaster', 3_000_000);
    old = await oldWayAdvance(verma, 5_000_000);
  });

  it('Pay advance refuses, on every order of the contractor on the site, and says why', async () => {
    expect(ok(await payableOf(rcc))).toMatchObject({ agreedPaise: 5_000_000, paidPaise: 0, unlinkedPaise: 5_000_000 });
    for (const id of [rcc, plaster]) {
      expect(ok(await payOn(id), 409)).toMatchObject({ code: 'ADVANCE_UNLINKED', message: ERROR_MESSAGES.ADVANCE_UNLINKED('₹50,000') });
    }
    const [v] = await w.db.select().from(vouchers).where(and(eq(vouchers.payableKind, 'work_order_advance')));
    expect(v).toBeUndefined();
  });

  it('lists the payment that can be linked', async () => {
    const list = ok(await go(w.manager, 'GET', `/api/work-orders/${rcc}/unlinked-advances`));
    expect(list).toEqual([expect.objectContaining({ voucherId: old, date: DATE, amountPaise: 5_000_000, narration: 'Fictional advance paid before Pay advance' })]);
    expect(list[0].docNo).toMatch(/^PV\//);
    expect((await go(w.supervisor, 'GET', `/api/work-orders/${rcc}/unlinked-advances`)).statusCode).toBe(403);
  });

  it('only the owner or the accountant links, and never beyond the agreed advance', async () => {
    for (const who of [w.manager, w.supervisor]) expect((await link(old, rcc, who)).statusCode).toBe(403);
    expect(ok(await link(old, plaster), 422)).toMatchObject({ code: 'ADVANCE_LINK_MORE_THAN_AGREED', message: ERROR_MESSAGES.ADVANCE_LINK_MORE_THAN_AGREED('₹30,000') });
  });

  it('a payment that is not an advance to this contractor on this site cannot be linked', async () => {
    const bill = ok(await go(w.accountant, 'POST', '/api/vouchers', {
      type: 'payment', date: DATE, narration: 'Fictional supplier payment', projectId: w.projectId,
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, projectId: w.projectId, debitPaise: 100_000 },
        { accountId: w.A['1110'], creditPaise: 100_000 },
      ],
    }), 201);
    await post(bill.id);
    expect(ok(await link(bill.id, rcc), 422).code).toBe('ADVANCE_LINK_NOT_ADVANCE');
  });

  it('linked to the RCC order, it counts as paid there and Pay advance opens again', async () => {
    const after = ok(await link(old, rcc));
    expect(after).toMatchObject({ agreedPaise: 5_000_000, paidPaise: 5_000_000, payNowPaise: 0, unlinkedPaise: 0 });
    const [audit] = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, old), eq(auditLog.action, 'link_work_order_advance')));
    expect(audit).toMatchObject({
      actorId: w.accountant.id,
      before: { payableKind: null, payableId: null },
      after: { payableKind: 'work_order_advance', payableId: rcc, amountPaise: 5_000_000 },
    });
    // Linked once only.
    expect(ok(await link(old, plaster), 422).code).toBe('ADVANCE_LINK_NOT_ADVANCE');
    expect(ok(await payOn(rcc), 409).code).toBe('NOTHING_LEFT_TO_PAY');
    expect(ok(await go(w.manager, 'GET', `/api/work-orders/${rcc}/unlinked-advances`))).toEqual([]);
    const v = ok(await payOn(plaster), 201);
    expect(v).toMatchObject({ payableKind: 'work_order_advance', payableId: plaster, lines: expect.arrayContaining([expect.objectContaining({ debitPaise: 3_000_000 })]) });
  });

  it('a Pay advance voucher waiting when an old-way advance is posted is refused at approval', async () => {
    const tiling = await issuedWithAdvance(verma, 'Fictional tiling', 2_000_000);
    const draft = ok(await payOn(tiling), 201);
    await oldWayAdvance(verma, 1_500_000);
    await attachReceipt(w, draft.id);
    expect(ok(await go(w.accountant, 'POST', `/api/vouchers/${draft.id}/submit`, {}), 409).code).toBe('ADVANCE_UNLINKED');
  });
});
