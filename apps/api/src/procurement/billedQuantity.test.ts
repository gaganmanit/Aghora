import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { purchaseBillCreateSchema } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import { parties } from '../db/schema/masters.js';
import { purchaseBills } from '../db/schema/bills.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let sequence = 0;
let accountId: string;
const date = todayIst();
const quantity = '60000000000';
const receivedQuantity = '90000000000.000';
const totalQuantity = '120000000000.000';
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => {
  w = await billWorld();
  accountId = (await systemAccount(w.db, '2170')).id;
});
afterAll(async () => { await w?.ctx.close(); });
async function receivedOrder() {
  const n = ++sequence;
  const vendor = read(await go(w.accountant, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional cumulative bill supplier ' + n, stateCode: '23' }), 201);
  await w.db.update(parties).set({ verificationStatus: 'verified' }).where(eq(parties.id, vendor.id));
  const item = read(await go(w.accountant, 'POST', '/api/items', { code: 'BILLED-QUANTITY-' + n, name: 'Fictional cumulative bill material ' + n, category: 'material', uom: 'bag', gstBps: 1800 }), 201);
  read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: vendor.id, itemId: item.id, ratePaise: 1, gstBps: 1800, preferredRank: 1, validFrom: date }), 201);
  let po = read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: vendor.id, projectId: w.projectId, poDate: date, lines: [{ itemId: item.id, qty: receivedQuantity, ratePaise: 1, gstBps: 1800 }] }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) po = read(await go(actor, 'POST', '/api/purchase-orders/' + po.id + '/' + action, {}));
  let grn = read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: date, lines: [{ poLineId: po.lines[0].id, receivedQty: receivedQuantity }] }), 201);
  grn = read(await go(w.supervisor, 'POST', '/api/grns/' + grn.id + '/submit', {}));
  return { po, grn, vendor };
}
type Case = Awaited<ReturnType<typeof receivedOrder>>;
function payload(c: Case, billNo: string, lines = 1) {
  return { partyId: c.vendor.id, projectId: w.projectId, billNo, billDate: date, placeOfSupply: '23', purchaseOrderId: c.po.id,
    lines: Array.from({ length: lines }, (_, n) => ({ description: 'Fictional cumulative material ' + n, accountId, qty: quantity, unit: 'bag', ratePaise: 1, gstBps: 1800, poLineId: c.po.lines[0].id })) };
}
const bill = (c: Case, no: string, lines = 1) => go(w.accountant, 'POST', '/api/purchase-bills', payload(c, no, lines));
const currentPo = (c: Case) => go(w.accountant, 'GET', '/api/purchase-orders/' + c.po.id).then(r => read(r));
const billable = (c: Case, exclude = '') => go(w.accountant, 'GET', '/api/purchase-orders/' + c.po.id + '/billable' + (exclude ? '?excludeBillId=' + exclude : '')).then(r => read(r));
const openGrns = (c: Case, exclude = '') => go(w.accountant, 'GET', '/api/purchase-bills/open-grns?partyId=' + c.vendor.id + '&projectId=' + w.projectId + (exclude ? '&excludeBillId=' + exclude : '')).then(r => read(r));
const getBill = (id: string) => go(w.accountant, 'GET', '/api/purchase-bills/' + id).then(r => read(r));
const discard = (id: string) => go(w.accountant, 'POST', '/api/purchase-bills/' + id + '/discard', {}).then(r => read(r));

describe('Cumulative billed quantities larger than one row', () => {
  it('keeps two valid lines for one order line readable and billable without widening individual input', async () => {
    const c = await receivedOrder();
    const body = payload(c, 'FICTIONAL-SPLIT', 2);
    expect(purchaseBillCreateSchema.safeParse(body).success).toBe(true);
    const saved = read(await go(w.accountant, 'POST', '/api/purchase-bills', body), 201);
    expect(saved.match).toMatchObject({ status: 'qty_mismatch', lines: [{ billedTotalQty: totalQuantity, billQty: quantity + '.000', qtyOk: false }, { billedTotalQty: totalQuantity, billQty: quantity + '.000', qtyOk: false }] });
    expect((await currentPo(c)).lines[0].billedQty).toBe(totalQuantity);
    expect((await billable(c)).lines[0]).toMatchObject({ billedQty: totalQuantity, billableQty: '0.000' });
    expect(await openGrns(c)).toEqual([]);
    expect((await billable(c, saved.id)).lines[0]).toMatchObject({ billedQty: '0.000', billableQty: receivedQuantity });
    expect(await openGrns(c, saved.id)).toEqual([{ purchaseOrderId: c.po.id, poNo: c.po.docNo, projectId: w.projectId, valuePaise: 90_000_000_000 }]);
    const invalid = payload(c, 'FICTIONAL-INVALID');
    invalid.lines[0]!.qty = totalQuantity;
    expect(read(await go(w.accountant, 'POST', '/api/purchase-bills', invalid), 400).code).toBe('VALIDATION');
    expect((await getBill(saved.id)).lines).toHaveLength(2);
  });
  it('keeps simultaneous drafts readable and lets both be discarded after they commit', async () => {
    const c = await receivedOrder();
    let locked!: () => void;
    let release!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const untilRelease = new Promise<void>(resolve => { release = resolve; });
    // Pause only these test transactions at their final audit write. Each sees the
    // other bill as uncommitted, which reproduces the state the API must still read.
    const holding = w.db.transaction(async tx => {
      await tx.execute(sql`lock table audit_log in share mode`);
      locked();
      await untilRelease;
    });
    await ready;
    const first = Promise.resolve(bill(c, 'FICTIONAL-SIMULTANEOUS-A'));
    const second = Promise.resolve(bill(c, 'FICTIONAL-SIMULTANEOUS-B'));
    let waiting = 0;
    try {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const activity = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_locks where relation='audit_log'::regclass and database=(select oid from pg_database where datname=current_database()) and mode='RowExclusiveLock' and not granted`);
        waiting = activity.rows[0]!.n;
        if (waiting === 2) break;
        await new Promise(resolve => setTimeout(resolve, 15));
      }
    } finally { release(); await holding; }
    const results = await Promise.all([first, second]);
    expect(waiting, 'Both independent drafts reached their audit write').toBe(2);
    const saved = results.map(r => read(r, 201));
    expect(saved[0].id).not.toBe(saved[1].id);
    expect((await currentPo(c)).lines[0].billedQty).toBe(totalQuantity);
    expect((await billable(c)).lines[0].billableQty).toBe('0.000');
    expect(await openGrns(c)).toEqual([]);
    for (const row of saved) expect((await getBill(row.id)).match.lines[0].billedTotalQty).toBe(totalQuantity);
    expect((await discard(saved[0].id)).status).toBe('cancelled');
    expect((await currentPo(c)).lines[0].billedQty).toBe(quantity + '.000');
    expect((await billable(c)).lines[0].billableQty).toBe('30000000000.000');
    expect((await openGrns(c))[0].valuePaise).toBe(30_000_000_000);
    expect((await discard(saved[1].id)).status).toBe('cancelled');
    for (const row of saved) expect(await getBill(row.id)).toMatchObject({ status: 'cancelled', lines: [{ qty: quantity + '.000' }] });
    expect((await currentPo(c)).lines[0].billedQty).toBe('0.000');
    expect((await billable(c)).lines[0].billableQty).toBe(receivedQuantity);
    expect((await openGrns(c))[0].valuePaise).toBe(90_000_000_000);
    expect((await w.db.select().from(purchaseBills).where(eq(purchaseBills.purchaseOrderId, c.po.id))).map(row => row.status)).toEqual(['cancelled', 'cancelled']);
  });
  it('returns the billed-quantity refusal for receipt reversal and releases it after discarding the bill', async () => {
    const c = await receivedOrder();
    const saved = read(await bill(c, 'FICTIONAL-RECEIPT-CHECK', 2), 201);
    const refused = read(await go(w.owner, 'POST', '/api/grns/' + c.grn.id + '/cancel', { reason: 'Fictional receipt correction', date }), 409);
    expect(refused.code).toBe('GRN_BILLED');
    expect(refused.message).toContain('120000000000');
    expect((await currentPo(c)).lines[0].receivedQty).toBe(receivedQuantity);
    await discard(saved.id);
    expect(read(await go(w.owner, 'POST', '/api/grns/' + c.grn.id + '/cancel', { reason: 'Fictional receipt correction', date })).status).toBe('cancelled');
    expect((await currentPo(c)).lines[0]).toMatchObject({ billedQty: '0.000', receivedQty: '0.000' });
    expect(await getBill(saved.id)).toMatchObject({ status: 'cancelled', match: { status: 'qty_mismatch' } });
    expect(await openGrns(c)).toEqual([]);
  });
  it('preserves the audited quantity mismatch override and reads the bill after reversal', async () => {
    const c = await receivedOrder();
    const saved = read(await bill(c, 'FICTIONAL-EXCEPTION', 2), 201);
    read(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: saved.id }, { filename: 'fictional-bill.jpg', content: SAMPLE.jpeg }), 201);
    read(await go(w.accountant, 'POST', '/api/purchase-bills/' + saved.id + '/submit', {}));
    read(await go(w.manager, 'POST', '/api/purchase-bills/' + saved.id + '/verify', {}));
    expect(read(await go(w.owner, 'POST', '/api/purchase-bills/' + saved.id + '/approve', {}), 422).code).toBe('MATCH_COMMENT_REQUIRED');
    expect(await getBill(saved.id)).toMatchObject({ status: 'verified', journalEntryId: null });
    const posted = read(await go(w.owner, 'POST', '/api/purchase-bills/' + saved.id + '/approve', { comment: 'Fictional approved quantity exception' }));
    expect(posted.status).toBe('posted');
    expect(posted.history.at(-1)).toMatchObject({ action: 'approve', comment: 'Fictional approved quantity exception' });
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines.reduce((total, line) => total + line.debit - line.credit, 0)).toBe(0);
    expect(lines.filter(line => line.code === '2170').reduce((total, line) => total + line.debit, 0)).toBe(120_000_000_000);
    expect(read(await go(w.owner, 'POST', '/api/purchase-bills/' + saved.id + '/cancel', { comment: 'Fictional exception reversal', date })).status).toBe('cancelled');
    expect(await getBill(saved.id)).toMatchObject({ status: 'cancelled', lines: [{ qty: quantity + '.000' }, { qty: quantity + '.000' }] });
    expect((await billable(c)).lines[0].billableQty).toBe(receivedQuantity);
  });
});
