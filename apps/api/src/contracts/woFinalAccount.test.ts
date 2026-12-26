import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TDS_SECTION_393_NOTE } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { auditLog } from '../db/schema/documents.js';
import { workOrders } from '../db/schema/contracts.js';
import { journalLines } from '../db/schema/accounting.js';
import { attachReceipt, billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder, verifiedMeasurement } from '../test/workOrders.js';
import { workOrderFinalAccount } from './finalAccount.js';

// Pass 10, 3.3 (research C1): the contractor's final account, and closing the order.
let w: BillWorld;
let verma: string;
let wo: { id: string; itemId: string; docNo: string };
const DATE = '2026-12-10';
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
async function post(voucherId: string) {
  await attachReceipt(w, voucherId);
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, u, 'POST', `/api/vouchers/${voucherId}/${action}`, {}));
}
const close = (actor = w.manager, body: Record<string, unknown> = {}) =>
  call(w.app, actor, 'POST', `/api/work-orders/${wo.id}/close`, { reason: 'Frame finished and measured (fictional)', ...body });

/** The contractor's net balance on the site, credit positive: 2110 + 2150 − 1140. */
async function ledgerNet(): Promise<number> {
  let net = 0;
  for (const [code, sign] of [['2110', 1], ['2150', 1], ['1140', 1]] as const) {
    const acc = (await systemAccount(w.db, code)).id;
    const rows = await w.db.select().from(journalLines).where(and(eq(journalLines.accountId, acc), eq(journalLines.partyId, verma), eq(journalLines.projectId, w.projectId)));
    net += sign * rows.reduce((s, l) => s + l.creditPaise - l.debitPaise, 0);
  }
  return net;
}

beforeAll(async () => {
  w = await billWorld();
  verma = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
  const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId: verma, title: 'Fictional rates', validFrom: '2026-11-01',
    items: [{ description: 'Fictional RCC labour', uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0 }],
  }), 201);
  const created = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId: verma, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Fictional RCC frame', woDate: '2026-12-01',
    retentionBps: 500, advancePaise: 10_000_000, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0].id, qty: '200' }],
  }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${created.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${created.id}/verify`, {}));
  const issued = ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${created.id}/approve`, {}));
  wo = { id: created.id, itemId: issued.items[0].id, docNo: issued.docNo };
  // The agreed advance of ₹1,00,000, paid with Pay advance.
  const adv = ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/pay-advance`, { date: DATE, cashBankAccountId: w.A['1110'] }), 201);
  await post(adv.id);
  // 100 cum at ₹1,200 measured and billed, recovering ₹70,000 of the advance.
  await verifiedMeasurement(w, wo, '2026-12-12', '100');
  const ra = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: '2026-12-15', deductions: [], advanceRecoveryPaise: 7_000_000 }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/ra-bills/${ra.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/ra-bills/${ra.id}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/ra-bills/${ra.id}/approve`, {}));
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe("the contractor's final account", () => {
  it('advance not recovered blocks a plain close', async () => {
    const fa = await workOrderFinalAccount(w.db, wo.id);
    expect(fa).toMatchObject({
      workValuePaise: 12_000_000,
      billedPaise: 12_000_000,
      retentionHeldPaise: 600_000,
      advanceGivenPaise: 10_000_000,
      advanceRecoveredPaise: 7_000_000,
      advanceOutstandingPaise: 3_000_000,
      openRecoveriesPaise: 0,
      unlinkedAdvance: false,
      toAcknowledgePaise: 3_000_000,
    });
    expect(fa.tdsLabel).toContain(TDS_SECTION_393_NOTE);
    expect(fa.tdsPaise).toBeGreaterThan(0);
    const res = await close();
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: 'WO_FINAL_OWNER' });
    expect(res.json().message).toContain('₹30,000');
  });

  it('payable less advance plus retention ties to the ledger', async () => {
    const fa = await workOrderFinalAccount(w.db, wo.id);
    expect(fa.payablePaise + fa.retentionHeldPaise - fa.advanceOutstandingPaise).toBe(await ledgerNet());
    expect(fa.ledger.netPaise).toBe(await ledgerNet());
    expect(fa.ledger.differencePaise).toBe(0);
  });

  it('wrong figure is refused', async () => {
    const res = await close(w.owner, { acknowledgePaise: 2_999_900 });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'WO_FINAL_ACK' });
    expect(res.json().message).toContain('₹30,000');
    expect((await close(w.owner)).json().code).toBe('WO_FINAL_ACK');
  });

  it('supervisor cannot read it', async () => {
    expect((await call(w.app, w.supervisor, 'GET', `/api/work-orders/${wo.id}/final-account`)).statusCode).toBe(403);
    const office = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}/final-account`));
    expect(office).toMatchObject({ docNo: wo.docNo, contractorName: 'Verma Constructions (fictional)', advanceOutstandingPaise: 3_000_000 });
  });

  it('old unlinked advance refuses as Pay advance does', async () => {
    // Another contractor on the site, paid an advance the old way, naming no order.
    const sharma = await contractor(w, 'Sharma Builders (fictional)', 'ABCPS1234K');
    const other = await issuedWorkOrder(w, sharma, 'Fictional plaster');
    const v = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'payment', date: DATE, narration: 'Fictional advance paid before Pay advance', projectId: w.projectId,
      lines: [
        { accountId: (await systemAccount(w.db, '1140')).id, partyId: sharma, projectId: w.projectId, debitPaise: 500_000 },
        { accountId: w.A['1110'], creditPaise: 500_000 },
      ],
    }), 201);
    await post(v.id);
    const fa = await workOrderFinalAccount(w.db, other.id);
    expect(fa.unlinkedAdvance).toBe(true);
    expect(fa.advanceNote).toBe('Cannot check: an advance was paid without naming a work order. Link it from Pay advance first.');
    const res = await call(w.app, w.owner, 'POST', `/api/work-orders/${other.id}/close`, { reason: 'Plaster not needed (fictional)', acknowledgePaise: 0 });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('ADVANCE_UNLINKED');
  });

  it('owner closes with the figure and a reason', async () => {
    const figure = 3_000_000;
    ok(await close(w.owner, { acknowledgePaise: figure }));
    const [row] = await w.db.select().from(workOrders).where(eq(workOrders.id, wo.id));
    expect(row).toMatchObject({ workStatus: 'closed', closeAckPaise: figure, closeAckBy: w.owner.id, closeReason: 'Frame finished and measured (fictional)' });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, wo.id), eq(auditLog.action, 'close')));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ workStatus: 'closed', acknowledgedPaise: figure, reason: 'Frame finished and measured (fictional)' });
  });
});
