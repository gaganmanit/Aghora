import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import { parties } from '../db/schema/masters.js';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let itemId: string;
let sandId: string;
let grniId: string;
let sequence = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  grniId = (await systemAccount(w.db, '2170')).id;
  itemId = read(await go(w.accountant, 'POST', '/api/items', { code: 'AMEND-CEM', name: 'Cement PPC bag for amendments', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  sandId = read(await go(w.accountant, 'POST', '/api/items', { code: 'AMEND-SAND', name: 'River sand for amendments', category: 'material', uom: 'cft', gstBps: 500 }), 201).id;
  for (const id of [itemId, sandId]) {
    read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId: id, ratePaise: 38_000, gstBps: id === itemId ? 1800 : 500, preferredRank: 1, validFrom: date }), 201);
  }
});
afterAll(async () => {
  await w?.ctx.close();
});

/** An issued order of 100 bags at ₹380 + 18% (₹44,840), with `received` bags delivered. */
async function issued(received = '60') {
  let po = read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: date, lines: [{ itemId, qty: '100', ratePaise: 38_000, gstBps: 1800 }] }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    po = read(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${action}`, {}));
  }
  if (received !== '0') {
    const grn = read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: date, lines: [{ poLineId: po.lines[0].id, receivedQty: received }] }), 201);
    read(await go(w.supervisor, 'POST', `/api/grns/${grn.id}/submit`, {}));
  }
  return read(await go(w.accountant, 'GET', `/api/purchase-orders/${po.id}`));
}

const amend = (actor: Signed, po: { id: string }, body: Record<string, unknown>) => go(actor, 'POST', `/api/purchase-orders/${po.id}/amend`, body);
/** Decides the change waiting now (its id read fresh), or the one named by `amendmentId`. */
const decide = async (actor: Signed, po: { id: string }, decision: 'approve' | 'reject', comment?: string, amendmentId?: string) => {
  const id = amendmentId ?? (await go(w.accountant, 'GET', `/api/purchase-orders/${po.id}`)).json().pendingAmendment?.id ?? '00000000-0000-4000-8000-000000000000';
  return go(actor, 'POST', `/api/purchase-orders/${po.id}/amendment/${decision}`, { amendmentId: id, ...(comment ? { comment } : {}) });
};
/** The vendor's Goods Received Not Billed (2170) balance on this order's postings, debit minus credit. */
const grniBalance = async () =>
  Number((await w.db.execute(sql`select coalesce(sum(debit_paise - credit_paise), 0)::bigint as n from journal_lines where account_id = ${grniId} and party_id = ${w.vendorId}`)).rows[0]!.n);
const bill = (po: any, qty: string, ratePaise = 38_000) =>
  go(w.accountant, 'POST', '/api/purchase-bills', {
    partyId: w.vendorId, projectId: w.projectId, billNo: `AMEND-${++sequence}`, billDate: date, placeOfSupply: '23', purchaseOrderId: po.id,
    lines: [{ description: 'Cement', accountId: grniId, qty, unit: 'bag', ratePaise, gstBps: 1800, poLineId: po.lines[0].id }],
  });

describe('changing an issued purchase order', () => {
  it('raise quantity after part receipt', async () => {
    const po = await issued('60');
    const proposed = read(await amend(w.accountant, po, { reason: 'Slab area grew', lines: [{ lineId: po.lines[0].id, qty: '150', ratePaise: 38_000 }] }));
    // Waiting for approval: the order is unchanged until then.
    expect(proposed.amendmentNo).toBe(0);
    expect(proposed.lines[0].qty).toBe('100.000');
    expect(proposed.pendingAmendment).toMatchObject({ reason: 'Slab area grew', oldTotalPaise: 4_484_000, newTotalPaise: 6_726_000 });
    expect(read(await amend(w.accountant, po, { reason: 'Second change', lines: [{ lineId: po.lines[0].id, qty: '160', ratePaise: 38_000 }] }), 409).code).toBe('PO_AMENDMENT_PENDING');
    // Maker-checker: the person who proposed it does not approve it.
    expect(read(await decide(w.accountant, po, 'approve'), 403).code).toBe('FORBIDDEN');

    const after = read(await decide(w.manager, po, 'approve'));
    expect(after.amendmentNo).toBe(1);
    expect(after.pendingAmendment).toBeNull();
    expect(after.lines[0]).toMatchObject({ qty: '150.000', receivedQty: '60.000', taxablePaise: 5_700_000 });
    expect(Number(after.lines[0].qty) - Number(after.lines[0].receivedQty)).toBe(90);
    expect(after.totalPaise).toBe(6_726_000);
    expect(after.receiptStatus).toBe('partial');
    expect(after.amendments).toEqual([expect.objectContaining({ amendmentNo: 1, reason: 'Slab area grew', oldTotalPaise: 4_484_000, newTotalPaise: 6_726_000 })]);
    const rows = await w.db.execute(sql`select amendment_no, before->'lines'->0->>'qty' as before_qty, after->'lines'->0->>'qty' as after_qty from purchase_order_amendments where po_id = ${po.id}`);
    expect(rows.rows).toEqual([{ amendment_no: 1, before_qty: '100.000', after_qty: '150.000' }]);
    // A further delivery is accepted against the new quantity.
    const grn = read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: date, lines: [{ poLineId: po.lines[0].id, receivedQty: '90' }] }), 201);
    read(await go(w.supervisor, 'POST', `/api/grns/${grn.id}/submit`, {}));
    expect(read(await go(w.accountant, 'GET', `/api/purchase-orders/${po.id}`)).receiptStatus).toBe('received');
  });

  it('cannot go below received', async () => {
    const po = await issued('60');
    const res = read(await amend(w.accountant, po, { reason: 'Less needed', lines: [{ lineId: po.lines[0].id, qty: '50', ratePaise: 38_000 }] }), 422);
    expect(res.code).toBe('PO_QTY_BELOW_RECEIVED');
    expect(res.message).toBe(ERROR_MESSAGES.PO_QTY_BELOW_RECEIVED('Line 1', '60 bag'));
    // Down to exactly what was received closes the line.
    read(await amend(w.accountant, po, { reason: 'No more needed', lines: [{ lineId: po.lines[0].id, qty: '60', ratePaise: 38_000 }] }));
    expect(read(await decide(w.manager, po, 'approve')).receiptStatus).toBe('received');
  });

  it('cannot change a billed rate', async () => {
    // Billed ahead of delivery: nothing received yet, the bill still fixes the rate.
    const po = await issued('0');
    expect(read(await bill(po, '60'), 201).id).toBeTruthy();
    expect(read(await amend(w.accountant, po, { reason: 'Steel rate up', lines: [{ lineId: po.lines[0].id, qty: '100', ratePaise: 40_000 }] }), 422).code).toBe('PO_RATE_BILLED');
    // A new line at its own rate is fine.
    const added = read(await amend(w.accountant, po, { reason: 'Sand for plaster', lines: [{ itemId: sandId, qty: '200', ratePaise: 6_000 }] }));
    expect(added.pendingAmendment.lines).toHaveLength(1);
    const after = read(await decide(w.owner, po, 'approve'));
    expect(after.lines).toHaveLength(2);
    expect(after.lines[1]).toMatchObject({ lineNo: 2, itemId: sandId, qty: '200.000', ratePaise: 6_000, gstBps: 500 });
  });

  it('over the owner limit needs the owner', async () => {
    const po = await issued('0');
    // 300 bags: ₹1,34,520, above the ₹1,00,000 limit.
    read(await amend(w.accountant, po, { reason: 'Whole building now', lines: [{ lineId: po.lines[0].id, qty: '300', ratePaise: 38_000 }] }));
    const refused = read(await decide(w.manager, po, 'approve'), 403);
    expect(refused.code).toBe('OWNER_APPROVAL_REQUIRED');
    const after = read(await decide(w.owner, po, 'approve'));
    expect(after.totalPaise).toBe(13_452_000);
  });

  it('a rejected change leaves the order as it was', async () => {
    const po = await issued('0');
    read(await amend(w.accountant, po, { reason: 'Maybe more', lines: [{ lineId: po.lines[0].id, qty: '120', ratePaise: 38_000 }] }));
    expect(read(await decide(w.manager, po, 'reject'), 422).code).toBe('COMMENT_REQUIRED');
    const after = read(await decide(w.manager, po, 'reject', 'Not needed yet'));
    expect(after).toMatchObject({ amendmentNo: 0, pendingAmendment: null, totalPaise: 4_484_000 });
    expect(read(await decide(w.manager, po, 'approve'), 409).code).toBe('PO_NO_AMENDMENT');
  });

  it('only an issued open order can be changed', async () => {
    const draft = read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: date, lines: [{ itemId, qty: '10', ratePaise: 38_000, gstBps: 1800 }] }), 201);
    expect(read(await amend(w.accountant, draft, { reason: 'Too early', lines: [{ lineId: draft.lines[0].id, qty: '20', ratePaise: 38_000 }] }), 409).code).toBe('NOT_AMENDABLE');
    const po = await issued('60');
    read(await go(w.manager, 'POST', `/api/purchase-orders/${po.id}/short-close`, { reason: 'Supplier out of stock' }));
    expect(read(await amend(w.accountant, po, { reason: 'Try again', lines: [{ lineId: po.lines[0].id, qty: '120', ratePaise: 38_000 }] }), 409).code).toBe('NOT_AMENDABLE');
  });

  it('a supervisor cannot change an order', async () => {
    const po = await issued('0');
    expect((await amend(w.supervisor, po, { reason: 'More bags', lines: [{ lineId: po.lines[0].id, qty: '120', ratePaise: 38_000 }] })).statusCode).toBe(403);
  });

  it('a supervisor\'s order list carries no rate or total of a waiting change', async () => {
    const po = await issued('0');
    read(await amend(w.accountant, po, { reason: 'More bags at a new rate', lines: [{ lineId: po.lines[0].id, qty: '120', ratePaise: 39_000 }] }));
    const list = read(await go(w.supervisor, 'GET', '/api/purchase-orders'));
    const row = list.find((r: any) => r.id === po.id);
    expect(row).toBeTruthy();
    expect(row.hasPendingAmendment).toBe(true);
    expect(row.pendingAmendment).toBeUndefined();
    expect(JSON.stringify(list)).not.toMatch(/ratePaise|TotalPaise/);
    // The office list still has the change.
    const office = read(await go(w.accountant, 'GET', '/api/purchase-orders')).find((r: any) => r.id === po.id);
    expect(office.pendingAmendment).toMatchObject({ newTotalPaise: 5_522_400 });
    read(await decide(w.manager, po, 'reject', 'Not now'));
  });

  it('cannot change the rate of a received line, so goods received not billed clears', async () => {
    const before = await grniBalance();
    const po = await issued('60');
    const res = read(await amend(w.accountant, po, { reason: 'Cement rate up', lines: [{ lineId: po.lines[0].id, qty: '100', ratePaise: 40_000 }] }), 422);
    expect(res.code).toBe('PO_RATE_RECEIVED');
    expect(res.message).toBe(ERROR_MESSAGES.PO_RATE_RECEIVED('Line 1'));
    expect(res.message).toMatch(/debit note/);
    expect(res.message).toMatch(/new order/);
    // Received and billed at the order rate: 2170 nets to zero for this order.
    const saved = read(await bill(po, '60'), 201);
    read(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: saved.id }, { filename: 'bill.jpg', content: SAMPLE.jpeg }), 201);
    for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      read(await go(actor, 'POST', `/api/purchase-bills/${saved.id}/${action}`, {}));
    }
    expect(await grniBalance()).toBe(before);
  });

  it('a rate change proposed before delivery is refused at approval once goods arrive', async () => {
    const po = await issued('0');
    read(await amend(w.accountant, po, { reason: 'Cement rate up', lines: [{ lineId: po.lines[0].id, qty: '100', ratePaise: 40_000 }] }));
    const grn = read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: date, lines: [{ poLineId: po.lines[0].id, receivedQty: '10' }] }), 201);
    read(await go(w.supervisor, 'POST', `/api/grns/${grn.id}/submit`, {}));
    expect(read(await decide(w.manager, po, 'approve'), 422).code).toBe('PO_RATE_RECEIVED');
  });

  it('cannot bring the quantity below what is billed', async () => {
    const po = await issued('0');
    // Billed ahead of delivery.
    read(await bill(po, '100'), 201);
    const res = read(await amend(w.accountant, po, { reason: 'Less needed', lines: [{ lineId: po.lines[0].id, qty: '10', ratePaise: 38_000 }] }), 422);
    expect(res.code).toBe('PO_QTY_BELOW_BILLED');
    expect(res.message).toBe(ERROR_MESSAGES.PO_QTY_BELOW_BILLED('Line 1', '100 bag'));
  });

  it('a quantity cut proposed before billing is refused at approval once billed', async () => {
    const po = await issued('0');
    read(await amend(w.accountant, po, { reason: 'Less needed', lines: [{ lineId: po.lines[0].id, qty: '10', ratePaise: 38_000 }] }));
    read(await bill(po, '50'), 201);
    expect(read(await decide(w.manager, po, 'approve'), 422).code).toBe('PO_QTY_BELOW_BILLED');
  });

  it('an approver on a stale screen cannot approve a different change', async () => {
    const po = await issued('0');
    const a = read(await amend(w.accountant, po, { reason: 'Twenty more bags', lines: [{ lineId: po.lines[0].id, qty: '120', ratePaise: 38_000 }] }));
    const seen = a.pendingAmendment.id;
    expect(seen).toMatch(/^[0-9a-f-]{36}$/);
    // The proposer withdraws A and proposes B while the manager's screen still shows A.
    read(await decide(w.accountant, po, 'reject', 'Wrong count', seen));
    const b = read(await amend(w.accountant, po, { reason: 'Many more bags', lines: [{ lineId: po.lines[0].id, qty: '200', ratePaise: 38_000 }] }));
    expect(b.pendingAmendment.id).not.toBe(seen);
    const stale = read(await decide(w.manager, po, 'approve', undefined, seen), 409);
    expect(stale.code).toBe('PO_AMENDMENT_CHANGED');
    expect(stale.message).toBe(ERROR_MESSAGES.PO_AMENDMENT_CHANGED);
    expect(read(await decide(w.manager, po, 'reject', 'Stale', seen), 409).code).toBe('PO_AMENDMENT_CHANGED');
    // Without the change's id the decision is refused outright.
    expect((await go(w.manager, 'POST', `/api/purchase-orders/${po.id}/amendment/approve`, {})).statusCode).toBe(400);
    expect(read(await go(w.accountant, 'GET', `/api/purchase-orders/${po.id}`))).toMatchObject({ amendmentNo: 0, totalPaise: 4_484_000 });
    expect(read(await decide(w.manager, po, 'approve', undefined, b.pendingAmendment.id)).amendmentNo).toBe(1);
  });

  it('a waiting change is in the approvers\' inbox', async () => {
    const po = await issued('0');
    const inbox = async (actor: Signed) => read(await go(actor, 'GET', '/api/approvals/inbox')).filter((d: any) => d.id === po.id);
    expect(await inbox(w.manager)).toEqual([]);
    read(await amend(w.accountant, po, { reason: 'Twenty more bags', lines: [{ lineId: po.lines[0].id, qty: '120', ratePaise: 38_000 }] }));
    const [row] = await inbox(w.manager);
    expect(row).toMatchObject({ docType: 'purchase_order', status: 'posted', pendingChange: true, amountPaise: 5_380_800, changePaise: 896_800 });
    expect(row.narration).toMatch(/Twenty more bags/);
    expect(await inbox(w.owner)).toHaveLength(1);
    // Over the owner limit: only the owner's inbox.
    read(await decide(w.manager, po, 'reject', 'Redo'));
    expect(await inbox(w.manager)).toEqual([]);
    read(await amend(w.accountant, po, { reason: 'Whole building now', lines: [{ lineId: po.lines[0].id, qty: '300', ratePaise: 38_000 }] }));
    expect(await inbox(w.manager)).toEqual([]);
    expect(await inbox(w.owner)).toHaveLength(1);
    // The proposer does not see their own change to approve.
    const mine = read(await go(w.manager, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: date, lines: [{ itemId, qty: '5', ratePaise: 38_000, gstBps: 1800 }] }), 201);
    expect(mine.id).toBeTruthy();
    read(await decide(w.owner, po, 'approve'));
    expect(await inbox(w.owner)).toEqual([]);
  });

  it('amendment rows cannot be edited', async () => {
    await expect(w.db.execute(sql`update purchase_order_amendments set reason = 'changed later'`)).rejects.toMatchObject({ cause: { code: '23001' } });
    await expect(w.db.execute(sql`delete from purchase_order_amendments`)).rejects.toMatchObject({ cause: { code: '23001' } });
  });
});

describe('migration 0057 (re-review N-4)', () => {
  const backfill = readFileSync(join(MIGRATIONS_DIR, '0057_pass7_rereview_fixes.sql'), 'utf8');
  const run = async () => {
    for (const statement of backfill.split('--> statement-breakpoint')) if (statement.trim()) await w.db.execute(sql.raw(statement));
  };
  const pendingId = async (id: string) =>
    (await w.db.execute<{ id: string | null }>(sql`select pending_amendment->>'id' as id from purchase_orders where id = ${id}`)).rows[0]!.id;

  it('gives an id to a waiting change saved before changes had one, and a second run changes nothing', async () => {
    const po = await issued('0');
    read(await amend(w.accountant, po, { reason: 'Saved before ids', lines: [{ lineId: po.lines[0].id, qty: '110', ratePaise: 38_000 }] }));
    const other = await issued('0');
    read(await amend(w.accountant, other, { reason: 'Already has an id', lines: [{ lineId: other.lines[0].id, qty: '105', ratePaise: 38_000 }] }));
    const kept = await pendingId(other.id);
    // As written by c7eff2b: no id, so it could be neither approved nor rejected.
    await w.db.execute(sql`update purchase_orders set pending_amendment = pending_amendment - 'id' where id = ${po.id}`);
    expect(await pendingId(po.id)).toBeNull();

    await run();
    const given = await pendingId(po.id);
    expect(given).toMatch(/^[0-9a-f-]{36}$/);
    expect(await pendingId(other.id)).toBe(kept);
    await run();
    expect(await pendingId(po.id)).toBe(given);
    expect(read(await decide(w.manager, po, 'approve', undefined, given!)).amendmentNo).toBe(1);
    read(await decide(w.manager, other, 'reject', 'Not needed'));
  });
});
