import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { stockMovements } from '../db/schema/procurement.js';
import { siteAssetEvents } from '../db/schema/inventory.js';
import { setSetting } from '../masters/settings.js';
import { stockBalance } from '../procurement/stock.js';
import { systemAccount } from '../accounting/accounts.js';
import { attachReceipt, billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let cement: string;
let steel: string;
let spade: string;
let mixer: string;

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const code = (res: { statusCode: number; body: string }) => JSON.parse(res.body).code as string;

async function newItem(body: Record<string, unknown>) {
  return ok(await call(w.app, w.accountant, 'POST', '/api/items', body), 201).id as string;
}

/** Opening stock straight into the ledger (as if received on a GRN). */
async function receive(projectId: string, itemId: string, qty: string, unitCostPaise: number, date = '2026-12-01') {
  const valuePaise = Math.round((Number(qty) * unitCostPaise));
  await w.db.insert(stockMovements).values({ projectId, itemId, date, type: 'GRN_IN', qty, unitCostPaise, valuePaise, sourceType: 'opening', createdBy: w.owner.id });
}

async function balance(projectId: string, itemId: string) {
  const b = await stockBalance(w.db, projectId, itemId);
  return { qty: Number(b.qtyMilli) / 1000, valuePaise: b.valuePaise };
}

/** A posted receipt from the contractor: Dr 1110 Cash, Cr 5310 Recoveries from Contractors (the site). */
async function recoveryReceipt(amountPaise: number): Promise<{ id: string; docNo: string }> {
  const recoveries = (await systemAccount(w.db, '5310')).id;
  const cash = (await systemAccount(w.db, '1110')).id;
  const v = ok(
    await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'receipt', date: '2026-12-10', narration: 'Cement wastage recovered in cash',
      lines: [{ accountId: cash, debitPaise: amountPaise }, { accountId: recoveries, projectId: w.projectId, creditPaise: amountPaise }],
    }),
    201,
  );
  await attachReceipt(w, v.id);
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, u, 'POST', `/api/vouchers/${v.id}/${action}`, {}));
  return ok(await call(w.app, w.accountant, 'GET', `/api/vouchers/${v.id}`));
}

const photo = (u: Signed, docType: string, docId: string) => upload(w.app, u, { docType, docId }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });

beforeAll(async () => {
  w = await billWorld();
  cement = await newItem({ code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 });
  steel = await newItem({ code: 'STL', name: 'TMT 12 mm', category: 'material', uom: 'kg', gstBps: 1800 });
  spade = await newItem({ code: 'SPADE', name: 'Spade', category: 'tool', uom: 'nos', gstBps: 1800 });
  mixer = await newItem({ code: 'MIXER', name: 'Concrete mixer', category: 'machinery', uom: 'nos', gstBps: 1800 });
  await receive(w.projectId, cement, '100', 400_00); // ₹40,000
  await receive(w.projectId, steel, '1000', 65_00); // ₹65,000
  await receive(w.projectId, spade, '20', 450_00); // ₹9,000
  await receive(w.projectId, mixer, '1', 85_000_00);
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('wastage', () => {
  let wastageId: string;

  it('needs a photo, is approved by a manager and posts Dr 5610 / Cr 1195 at weighted average cost', async () => {
    const created = ok(
      await call(w.app, w.supervisor, 'POST', '/api/wastage', {
        projectId: w.projectId,
        wastageDate: '2026-12-05',
        itemId: cement,
        qty: '5',
        reason: 'transit_damage',
        note: 'Bags torn while unloading',
        contractorId: w.contractorId,
      }),
      201,
    );
    wastageId = created.id;
    // The supervisor sees no money.
    expect(created.valuePaise).toBeUndefined();
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/wastage/${wastageId}/submit`, {}))).toBe('ATTACHMENT_REQUIRED');
    ok(await photo(w.supervisor, 'wastage', wastageId), 201);
    const submitted = ok(await call(w.app, w.supervisor, 'POST', `/api/wastage/${wastageId}/submit`, {}));
    expect(submitted.status).toBe('submitted');
    // Not by the accountant, not by the supervisor.
    expect((await call(w.app, w.accountant, 'POST', `/api/wastage/${wastageId}/approve`, {})).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', `/api/wastage/${wastageId}/approve`, {})).statusCode).toBe(403);
    const posted = ok(await call(w.app, w.manager, 'POST', `/api/wastage/${wastageId}/approve`, {}));
    expect(posted.status).toBe('posted');
    expect(posted.docNo).toMatch(/^WST\/26-27\//);
    expect(posted.valuePaise).toBe(2000_00);
    expect(posted.valueIsEstimate).toBe(false);
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '1195', debit: 0, credit: 2000_00, partyId: null, projectId: w.projectId },
      { code: '5610', debit: 2000_00, credit: 0, partyId: null, projectId: w.projectId },
    ]);
    expect(await balance(w.projectId, cement)).toEqual({ qty: 95, valuePaise: 38_000_00 });
    expect(posted.recovery).toMatchObject({ amountPaise: 2000_00, status: 'open' });
  });

  it('refuses more than the stock on hand', async () => {
    const big = ok(await call(w.app, w.supervisor, 'POST', '/api/wastage', { projectId: w.projectId, wastageDate: '2026-12-05', itemId: cement, qty: '500', reason: 'handling', note: 'x' }), 201);
    ok(await photo(w.supervisor, 'wastage', big.id), 201);
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/wastage/${big.id}/submit`, {}))).toBe('INSUFFICIENT_STOCK');
    ok(await call(w.app, w.supervisor, 'POST', `/api/wastage/${big.id}/discard`, {}));
  });

  it('keeps supervisors to their own sites', async () => {
    expect((await call(w.app, w.supervisor, 'POST', '/api/wastage', { projectId: w.otherProjectId, wastageDate: '2026-12-05', itemId: cement, qty: '1', reason: 'handling', note: 'x' })).statusCode).toBe(403);
  });

  it('lists the contractor recovery for RA bills; outside a bill it is settled only by a posted voucher crediting 5310', async () => {
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`));
    expect(r.totalPaise).toBe(2000_00);
    expect(r.recoveries).toHaveLength(1);
    const rec = r.recoveries[0];
    expect(rec).toMatchObject({ sourceType: 'wastage', sourceId: wastageId, status: 'open', projectId: w.projectId });
    // Supervisors cannot read recoveries; managers cannot settle them.
    expect((await call(w.app, w.supervisor, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`)).statusCode).toBe(403);
    expect((await call(w.app, w.manager, 'POST', `/api/wastage/recoveries/${rec.id}/recover`, { voucherNo: 'RV/26-27/00001' })).statusCode).toBe(403);
    // A free-text reference no longer settles it: the books must show the money.
    expect((await call(w.app, w.accountant, 'POST', `/api/wastage/recoveries/${rec.id}/recover`, { raBillRef: 'RA-3', recoveredOn: '2026-12-10' })).statusCode).toBe(400);
    expect(code(await call(w.app, w.accountant, 'POST', `/api/wastage/recoveries/${rec.id}/recover`, { voucherNo: 'RV/26-27/99999' }))).toBe('UNKNOWN_VOUCHER');
    const short = await recoveryReceipt(1500_00);
    expect(code(await call(w.app, w.accountant, 'POST', `/api/wastage/recoveries/${rec.id}/recover`, { voucherNo: short.docNo }))).toBe('VOUCHER_SHORT');
    const cash = await recoveryReceipt(2000_00);
    const done = ok(await call(w.app, w.accountant, 'POST', `/api/wastage/recoveries/${rec.id}/recover`, { voucherNo: cash.docNo }));
    expect(done).toMatchObject({ status: 'recovered', raBillRef: cash.docNo, voucherId: cash.id, recoveredOn: '2026-12-10' });
    expect(code(await call(w.app, w.accountant, 'POST', `/api/wastage/recoveries/${rec.id}/recover`, { voucherNo: cash.docNo }))).toBe('RECOVERY_NOT_OPEN');
    // Cancelling the receipt reverses the 5310 credit, so the recovery is open again; settle it once more.
    ok(await call(w.app, w.owner, 'POST', `/api/vouchers/${cash.id}/cancel`, { comment: 'Cheque bounced' }));
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`)).totalPaise).toBe(2000_00);
    const again = await recoveryReceipt(2000_00);
    ok(await call(w.app, w.accountant, 'POST', `/api/wastage/recoveries/${rec.id}/recover`, { voucherNo: again.docNo }));
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`)).totalPaise).toBe(0);
    // Once recovered, the wastage can no longer be cancelled.
    expect(code(await call(w.app, w.owner, 'POST', `/api/wastage/${wastageId}/cancel`, { comment: 'Logged twice' }))).toBe('RECOVERY_SETTLED');
  });

  it('cancelling an approved wastage reverses the entry, puts the stock back and waives the recovery', async () => {
    const x = ok(await call(w.app, w.manager, 'POST', '/api/wastage', { projectId: w.projectId, wastageDate: '2026-12-06', itemId: steel, qty: '10', reason: 'theft', note: 'Missing from yard', contractorId: w.contractorId }), 201);
    ok(await photo(w.manager, 'wastage', x.id), 201);
    ok(await call(w.app, w.manager, 'POST', `/api/wastage/${x.id}/submit`, {}));
    ok(await call(w.app, w.owner, 'POST', `/api/wastage/${x.id}/approve`, {}));
    expect(await balance(w.projectId, steel)).toEqual({ qty: 990, valuePaise: 64_350_00 });
    const cancelled = ok(await call(w.app, w.owner, 'POST', `/api/wastage/${x.id}/cancel`, { comment: 'Found in the other shed' }));
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.recovery.status).toBe('waived');
    expect(await balance(w.projectId, steel)).toEqual({ qty: 1000, valuePaise: 65_000_00 });
  });
});

describe('physical stock audit', () => {
  let auditId: string;

  it('builds the count sheet from the book, flags variances beyond tolerance and needs a comment to approve', async () => {
    await setSetting(w.db, 'stock_audit.tolerance_pct', 2);
    const a = ok(await call(w.app, w.supervisor, 'POST', '/api/stock-audits', { projectId: w.projectId, auditDate: '2026-12-07' }), 201);
    auditId = a.id;
    const book = Object.fromEntries(a.lines.map((l: { itemId: string; bookQty: string }) => [l.itemId, l.bookQty]));
    expect(book[cement]).toBe('95.000');
    // The theft logged on the 6th was cancelled on a later day, so the book on the 7th still lacks it.
    expect(book[steel]).toBe('990.000');
    // One open audit per site.
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/stock-audits', { projectId: w.projectId, auditDate: '2026-12-07' }))).toBe('AUDIT_IN_PROGRESS');
    // Counting cement only is incomplete.
    ok(await call(w.app, w.supervisor, 'PATCH', `/api/stock-audits/${auditId}`, { lines: [{ itemId: cement, countedQty: '90' }] }));
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/stock-audits/${auditId}/submit`, {}))).toBe('COUNT_INCOMPLETE');
    // Cement 90 of 95 (-5.3%, flagged); steel 980 of 990 (-1%, within 2%); spades and the mixer as on book.
    ok(
      await call(w.app, w.supervisor, 'PATCH', `/api/stock-audits/${auditId}`, {
        lines: [
          { itemId: cement, countedQty: '90', remark: 'Five bags set hard' },
          { itemId: steel, countedQty: '980' },
          { itemId: spade, countedQty: '20' },
          { itemId: mixer, countedQty: '1' },
        ],
      }),
    );
    const sub = ok(await call(w.app, w.supervisor, 'POST', `/api/stock-audits/${auditId}/submit`, {}));
    expect(sub.status).toBe('submitted');
    expect(sub.flaggedCount).toBe(1);
    expect(sub.lines.find((l: { itemId: string }) => l.itemId === cement).flagged).toBe(true);
    expect(sub.lines.find((l: { itemId: string }) => l.itemId === steel).flagged).toBe(false);
    // The approval inbox shows it to a manager.
    const inbox = ok(await call(w.app, w.manager, 'GET', '/api/approvals/inbox'));
    expect(inbox.some((i: { docType: string; id: string }) => i.docType === 'stock_audit' && i.id === auditId)).toBe(true);
    expect(code(await call(w.app, w.manager, 'POST', `/api/stock-audits/${auditId}/approve`, {}))).toBe('COMMENT_REQUIRED');
  });

  it('approval posts ADJUSTMENT movements and Dr 5620 / Cr 1195 for the shortage', async () => {
    const posted = ok(await call(w.app, w.manager, 'POST', `/api/stock-audits/${auditId}/approve`, { comment: 'Hardened bags thrown out' }));
    expect(posted.status).toBe('posted');
    // Cement 5 × ₹400 + steel 10 × ₹65 = ₹2,650.
    expect(posted.shortagePaise).toBe(2650_00);
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '1195', debit: 0, credit: 2650_00, partyId: null, projectId: w.projectId },
      { code: '5620', debit: 2650_00, credit: 0, partyId: null, projectId: w.projectId },
    ]);
    const adj = await w.db.select().from(stockMovements).where(eq(stockMovements.sourceId, auditId));
    expect(adj.map((m) => [m.type, m.qty]).sort()).toEqual([
      ['ADJUSTMENT', '-10.000'],
      ['ADJUSTMENT', '-5.000'],
    ]);
    expect(await balance(w.projectId, cement)).toEqual({ qty: 90, valuePaise: 36_000_00 });
  });

  it('an excess found is valued at the current rate and debits site stock', async () => {
    const a = ok(await call(w.app, w.manager, 'POST', '/api/stock-audits', { projectId: w.projectId, auditDate: '2026-12-08' }), 201);
    ok(
      await call(w.app, w.manager, 'PATCH', `/api/stock-audits/${a.id}`, {
        lines: a.lines.map((l: { itemId: string; bookQty: string }) => ({ itemId: l.itemId, countedQty: l.itemId === cement ? '92' : l.bookQty })),
      }),
    );
    ok(await call(w.app, w.manager, 'POST', `/api/stock-audits/${a.id}/submit`, {}));
    // The creator cannot approve their own audit.
    expect((await call(w.app, w.manager, 'POST', `/api/stock-audits/${a.id}/approve`, { comment: 'ok' })).statusCode).toBe(403);
    const posted = ok(await call(w.app, w.manager2, 'POST', `/api/stock-audits/${a.id}/approve`, { comment: 'Recount confirmed' }));
    expect(posted.excessPaise).toBe(800_00);
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '1195', debit: 800_00, credit: 0, partyId: null, projectId: w.projectId },
      { code: '5620', debit: 0, credit: 800_00, partyId: null, projectId: w.projectId },
    ]);
    expect(await balance(w.projectId, cement)).toEqual({ qty: 92, valuePaise: 36_800_00 });
  });

  it('will not approve against a book that moved after submission: the count goes back to be checked', async () => {
    const sand = await newItem({ code: 'SAND', name: 'River sand', category: 'material', uom: 'cft', gstBps: 500 });
    await receive(w.projectId, sand, '100', 55_00, '2026-12-02');
    const a = ok(await call(w.app, w.supervisor, 'POST', '/api/stock-audits', { projectId: w.projectId, auditDate: '2026-12-09' }), 201);
    ok(
      await call(w.app, w.supervisor, 'PATCH', `/api/stock-audits/${a.id}`, {
        lines: a.lines.map((l: { itemId: string; bookQty: string }) => ({ itemId: l.itemId, countedQty: l.itemId === sand ? String(Number(l.bookQty) - 1) : l.bookQty })),
      }),
    );
    const sub = ok(await call(w.app, w.supervisor, 'POST', `/api/stock-audits/${a.id}/submit`, {}));
    const sandBook = Number(sub.lines.find((l: { itemId: string }) => l.itemId === sand).bookQty);
    expect(sub.bookChangedCount).toBe(0);
    // Five cft received on the 5th are entered only now, after the count went for approval.
    await receive(w.projectId, sand, '5', 55_00, '2026-12-05');
    const seen = ok(await call(w.app, w.manager, 'GET', `/api/stock-audits/${a.id}`));
    expect(seen.bookChangedCount).toBe(1);
    expect(seen.lines.find((l: { itemId: string }) => l.itemId === sand)).toMatchObject({ bookQty: `${sandBook}.000`, bookNowQty: `${sandBook + 5}.000` });
    const refused = await call(w.app, w.manager, 'POST', `/api/stock-audits/${a.id}/approve`, { comment: 'ok' });
    expect(refused.statusCode).toBe(409);
    expect(code(refused)).toBe('BOOK_CHANGED');
    // Nothing was posted; it is still awaiting approval.
    expect(ok(await call(w.app, w.manager, 'GET', `/api/stock-audits/${a.id}`)).status).toBe('submitted');
    expect(await w.db.select().from(stockMovements).where(eq(stockMovements.sourceId, a.id))).toHaveLength(0);
    // Sent back and resubmitted, the sheet carries the new book and can be approved.
    ok(await call(w.app, w.manager, 'POST', `/api/stock-audits/${a.id}/reject`, { comment: 'Sand received on the 5th was entered late; recount' }));
    const again = ok(await call(w.app, w.supervisor, 'POST', `/api/stock-audits/${a.id}/submit`, {}));
    expect(again.lines.find((l: { itemId: string }) => l.itemId === sand).bookQty).toBe(`${sandBook + 5}.000`);
    expect(again.bookChangedCount).toBe(0);
    expect(ok(await call(w.app, w.manager, 'POST', `/api/stock-audits/${a.id}/approve`, { comment: 'Six cft short; heap re-measured' })).status).toBe('posted');
  });

  it('a backdated count values its shortage at the cost as of the count, and will not take out stock issued since', async () => {
    const grit = await newItem({ code: 'GRIT', name: 'Grit 20 mm', category: 'material', uom: 'cft', gstBps: 500 });
    const pebble = await newItem({ code: 'PEBBLE', name: 'Pebbles', category: 'material', uom: 'cft', gstBps: 500 });
    await receive(w.otherProjectId, grit, '100', 50_00, '2026-12-02');
    await receive(w.otherProjectId, pebble, '10', 100_00, '2026-12-02');
    const a = ok(await call(w.app, w.manager, 'POST', '/api/stock-audits', { projectId: w.otherProjectId, auditDate: '2026-12-03' }), 201);
    const counts = (pebbleQty: string) => a.lines.map((l: { itemId: string; bookQty: string }) => ({ itemId: l.itemId, countedQty: l.itemId === grit ? '90' : l.itemId === pebble ? pebbleQty : l.bookQty }));
    ok(await call(w.app, w.manager, 'PATCH', `/api/stock-audits/${a.id}`, { lines: counts('5') }));
    ok(await call(w.app, w.manager, 'POST', `/api/stock-audits/${a.id}/submit`, {}));
    // After the count: dearer grit arrives (average now ₹60) and 8 of the 10 pebbles on the book are issued.
    await receive(w.otherProjectId, grit, '100', 70_00, '2026-12-09');
    await w.db.insert(stockMovements).values({ projectId: w.otherProjectId, itemId: pebble, date: '2026-12-10', type: 'ISSUE', qty: '-8', unitCostPaise: 100_00, valuePaise: -800_00, sourceType: 'opening', createdBy: w.owner.id });
    expect(code(await call(w.app, w.manager2, 'POST', `/api/stock-audits/${a.id}/approve`, { comment: 'ok' }))).toBe('STOCK_USED_SINCE_COUNT');
    // Recounted: the pebbles were all there; the grit shortage stands.
    ok(await call(w.app, w.manager2, 'POST', `/api/stock-audits/${a.id}/reject`, { comment: 'Recount the pebbles' }));
    ok(await call(w.app, w.manager, 'PATCH', `/api/stock-audits/${a.id}`, { lines: counts('10') }));
    ok(await call(w.app, w.manager, 'POST', `/api/stock-audits/${a.id}/submit`, {}));
    const posted = ok(await call(w.app, w.manager2, 'POST', `/api/stock-audits/${a.id}/approve`, { comment: 'Grit heap short' }));
    // 10 cft at ₹50 (the average on the 3rd), not at today's ₹60.
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '1195', debit: 0, credit: 500_00, partyId: null, projectId: w.otherProjectId },
      { code: '5620', debit: 500_00, credit: 0, partyId: null, projectId: w.otherProjectId },
    ]);
    expect(await balance(w.otherProjectId, grit)).toEqual({ qty: 190, valuePaise: 11_500_00 });
  });
});

describe('inter-site transfer', () => {
  it('moves stock at weighted average cost: TRANSFER_OUT / TRANSFER_IN and 1195 between projects', async () => {
    const t = ok(
      await call(w.app, w.supervisor, 'POST', '/api/stock-transfers', {
        fromProjectId: w.projectId,
        toProjectId: w.otherProjectId,
        transferDate: '2026-12-09',
        vehicleNo: 'mp04 gh 2211',
        lines: [{ itemId: steel, qty: '100' }],
      }),
      201,
    );
    expect(t.vehicleNo).toBe('MP04 GH 2211');
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/stock-transfers', { fromProjectId: w.projectId, toProjectId: w.projectId, transferDate: '2026-12-09', lines: [{ itemId: steel, qty: '1' }] }))).toBe('VALIDATION');
    ok(await call(w.app, w.supervisor, 'POST', `/api/stock-transfers/${t.id}/submit`, {}));
    const posted = ok(await call(w.app, w.manager, 'POST', `/api/stock-transfers/${t.id}/approve`, {}));
    expect(posted.status).toBe('posted');
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '1195', debit: 6500_00, credit: 0, partyId: null, projectId: w.otherProjectId },
      { code: '1195', debit: 0, credit: 6500_00, partyId: null, projectId: w.projectId },
    ]);
    expect(await balance(w.projectId, steel)).toEqual({ qty: 890, valuePaise: 57_850_00 });
    expect(await balance(w.otherProjectId, steel)).toEqual({ qty: 100, valuePaise: 6500_00 });
  });

  it('cannot be cancelled once the receiving site has used the stock', async () => {
    const t = ok(await call(w.app, w.manager, 'POST', '/api/stock-transfers', { fromProjectId: w.projectId, toProjectId: w.otherProjectId, transferDate: '2026-12-09', lines: [{ itemId: cement, qty: '2' }] }), 201);
    ok(await call(w.app, w.manager, 'POST', `/api/stock-transfers/${t.id}/submit`, {}));
    ok(await call(w.app, w.owner, 'POST', `/api/stock-transfers/${t.id}/approve`, {}));
    const used = ok(await call(w.app, w.manager, 'POST', '/api/wastage', { projectId: w.otherProjectId, wastageDate: '2026-12-10', itemId: cement, qty: '2', reason: 'handling', note: 'Dropped' }), 201);
    ok(await photo(w.manager, 'wastage', used.id), 201);
    ok(await call(w.app, w.manager, 'POST', `/api/wastage/${used.id}/submit`, {}));
    ok(await call(w.app, w.owner, 'POST', `/api/wastage/${used.id}/approve`, {}));
    expect(code(await call(w.app, w.owner, 'POST', `/api/stock-transfers/${t.id}/cancel`, { comment: 'Sent by mistake' }))).toBe('STOCK_ALREADY_USED');
  });
});

describe('stock reconciliation', () => {
  it('ties opening + receipts − issues − wastage ± transfers ± adjustments to closing', async () => {
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/stock/reconciliation?projectId=${w.projectId}&from=2026-12-01&to=2026-12-31`));
    const row = r.rows.find((x: { itemId: string }) => x.itemId === cement);
    // 100 in, 5 wasted, -5 audit, +2 audit, 2 out to the other site.
    expect(row).toMatchObject({ openingQty: '0.000', receiptsQty: '100.000', wastageQty: '5.000', transfersOutQty: '2.000', adjustmentsQty: '-3.000', closingQty: '90.000' });
    for (const x of r.rows) {
      const q = (k: string) => Number(x[`${k}Qty`]);
      expect(q('opening') + q('receipts') - q('issues') - q('toAssets') - q('wastage') + q('transfersIn') - q('transfersOut') + q('adjustments')).toBeCloseTo(q('closing'), 3);
      expect(x.openingPaise + x.receiptsPaise - x.issuesPaise - x.toAssetsPaise - x.wastagePaise + x.transfersInPaise - x.transfersOutPaise + x.adjustmentsPaise).toBe(x.closingPaise);
    }
    // Supervisors get quantities only.
    const sup = ok(await call(w.app, w.supervisor, 'GET', `/api/stock/reconciliation?projectId=${w.projectId}&from=2026-12-01&to=2026-12-31`));
    expect(sup.rows[0].closingPaise).toBeUndefined();
    expect((await call(w.app, w.supervisor, 'GET', `/api/stock/reconciliation?projectId=${w.otherProjectId}`)).statusCode).toBe(403);
  });
});

describe('site assets', () => {
  let mixerAsset: string;
  let spades: string;

  it('takes machinery out of site stock and capitalises it (Dr 1210 / Cr 1195)', async () => {
    const a = ok(
      await call(w.app, w.manager, 'POST', '/api/assets', {
        source: 'site_stock',
        name: 'Concrete mixer 10/7',
        category: 'machinery',
        itemId: mixer,
        qty: 1,
        acquiredOn: '2026-12-02',
        projectId: w.projectId,
        custodianType: 'user',
        custodianUserId: w.supervisor.id,
      }),
      201,
    );
    mixerAsset = a.id;
    expect(a.tag).toMatch(/^AST\//);
    expect(a.capitalised).toBe(true);
    expect(a.costPaise).toBe(85_000_00);
    const [je] = await w.db.execute<{ journal_entry_id: string }>(sql`select journal_entry_id from stock_movements where source_type = 'site_asset' and source_id = ${mixerAsset}`).then((r) => r.rows);
    expect(await entryLines(w.db, je!.journal_entry_id)).toEqual([
      { code: '1195', debit: 0, credit: 85_000_00, partyId: null, projectId: w.projectId },
      { code: '1210', debit: 85_000_00, credit: 0, partyId: null, projectId: w.projectId },
    ]);
    expect(await balance(w.projectId, mixer)).toEqual({ qty: 0, valuePaise: 0 });
  });

  it('expenses cheap tools (Dr 5630) and refuses non-tool items and duplicate tags', async () => {
    const s = ok(
      await call(w.app, w.manager, 'POST', '/api/assets', {
        source: 'site_stock',
        tag: 'spd-01',
        name: 'Spades',
        category: 'tool',
        itemId: spade,
        qty: 10,
        acquiredOn: '2026-12-02',
        projectId: w.projectId,
        custodianType: 'contractor',
        custodianContractorId: w.contractorId,
      }),
      201,
    );
    spades = s.id;
    expect(s.tag).toBe('SPD-01');
    expect(s.capitalised).toBe(false);
    expect(s.costPaise).toBe(4500_00);
    const [je] = await w.db.execute<{ journal_entry_id: string }>(sql`select journal_entry_id from stock_movements where source_type = 'site_asset' and source_id = ${spades}`).then((r) => r.rows);
    expect(await entryLines(w.db, je!.journal_entry_id)).toEqual([
      { code: '1195', debit: 0, credit: 4500_00, partyId: null, projectId: w.projectId },
      { code: '5630', debit: 4500_00, credit: 0, partyId: null, projectId: w.projectId },
    ]);
    expect(code(await call(w.app, w.manager, 'POST', '/api/assets', { source: 'direct', tag: 'SPD-01', name: 'x', category: 'tool', qty: 1, costPaise: 100, acquiredOn: '2026-12-02', projectId: w.projectId, custodianType: 'user', custodianUserId: w.manager.id }))).toBe('TAG_TAKEN');
    expect(code(await call(w.app, w.manager, 'POST', '/api/assets', { source: 'site_stock', name: 'x', category: 'tool', itemId: cement, qty: 1, acquiredOn: '2026-12-02', projectId: w.projectId, custodianType: 'user', custodianUserId: w.manager.id }))).toBe('ITEM_NOT_ASSET');
    expect((await call(w.app, w.supervisor, 'POST', '/api/assets', { source: 'direct', name: 'x', category: 'tool', qty: 1, costPaise: 100, acquiredOn: '2026-12-02', projectId: w.projectId, custodianType: 'user', custodianUserId: w.manager.id })).statusCode).toBe(403);
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/stock/reconciliation?projectId=${w.projectId}&from=2026-12-01&to=2026-12-31`));
    expect(r.rows.find((x: { itemId: string }) => x.itemId === spade)).toMatchObject({ toAssetsQty: '10.000', closingQty: '10.000' });
  });

  it('transfers keep a history; a check-in needs a photo', async () => {
    const moved = ok(await call(w.app, w.manager, 'POST', `/api/assets/${mixerAsset}/transfer`, { toProjectId: w.otherProjectId, date: '2026-12-10', custodianType: 'user', custodianUserId: w.manager.id, note: 'Slab casting at P-2' }));
    expect(moved.projectId).toBe(w.otherProjectId);
    expect(moved.events.map((e: { event: string }) => e.event)).toEqual(['transfer', 'register']);
    // History rows are append-only.
    await expect(w.db.update(siteAssetEvents).set({ note: 'x' }).where(eq(siteAssetEvents.assetId, mixerAsset))).rejects.toThrow();

    const v = ok(await call(w.app, w.supervisor, 'POST', `/api/assets/${spades}/verifications`, { foundQty: 9, condition: 'active', note: 'One with the mason', lat: 23.2, lng: 77.4 }), 201);
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/asset-verifications/${v.id}/record`, {}))).toBe('PHOTO_REQUIRED');
    ok(await photo(w.supervisor, 'asset_verification', v.id), 201);
    const after = ok(await call(w.app, w.supervisor, 'POST', `/api/asset-verifications/${v.id}/record`, {}));
    expect(after.lastVerifiedOn).toBeTruthy();
    expect(after.verificationDue).toBe(false);
    expect(after.costPaise).toBeUndefined(); // supervisor: no money
    // Not on the supervisor's site any more.
    expect((await call(w.app, w.supervisor, 'POST', `/api/assets/${mixerAsset}/verifications`, { foundQty: 1, condition: 'active' })).statusCode).toBe(403);
  });

  it('a write-off of capitalised machinery is approved and posts Dr 5640 / Cr 1210; tools just leave the register', async () => {
    const currentMixer = ok(await call(w.app, w.manager, 'GET', `/api/assets/${mixerAsset}`));
    const wo = ok(await call(w.app, w.manager, 'POST', '/api/asset-writeoffs', { assetId: mixerAsset, expectedProjectId: currentMixer.projectId, expectedTransferId: currentMixer.transferId, writeoffDate: '2026-12-11', qty: 1, reason: 'damaged_beyond_repair', note: 'Drum cracked' }), 201);
    ok(await photo(w.manager, 'asset_writeoff', wo.id), 201);
    ok(await call(w.app, w.manager, 'POST', `/api/asset-writeoffs/${wo.id}/submit`, {}));
    const posted = ok(await call(w.app, w.owner, 'POST', `/api/asset-writeoffs/${wo.id}/approve`, {}));
    expect(posted.status).toBe('posted');
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '1210', debit: 0, credit: 85_000_00, partyId: null, projectId: w.otherProjectId },
      { code: '5640', debit: 85_000_00, credit: 0, partyId: null, projectId: w.otherProjectId },
    ]);
    const asset = ok(await call(w.app, w.owner, 'GET', `/api/assets/${mixerAsset}`));
    expect(asset).toMatchObject({ condition: 'written_off', qty: 0, costPaise: 0 });

    const lost = ok(await call(w.app, w.supervisor, 'POST', '/api/asset-writeoffs', { assetId: spades, writeoffDate: '2026-12-11', qty: 2, reason: 'lost', note: 'Not found at check-in', contractorId: w.contractorId }), 201);
    ok(await photo(w.supervisor, 'asset_writeoff', lost.id), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/asset-writeoffs/${lost.id}/submit`, {}));
    const p2 = ok(await call(w.app, w.manager, 'POST', `/api/asset-writeoffs/${lost.id}/approve`, {}));
    expect(p2.journalEntryId).toBeNull();
    const s = ok(await call(w.app, w.owner, 'GET', `/api/assets/${spades}`));
    expect(s).toMatchObject({ qty: 8, costPaise: 3600_00, condition: 'active' });
    // The lost spades are recoverable from the contractor.
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`));
    expect(r.recoveries.find((x: { sourceType: string }) => x.sourceType === 'asset_writeoff')).toMatchObject({ amountPaise: 900_00, status: 'open' });
  });

  it('a directly entered asset is written off against 1210 only when its cost is in that ledger', async () => {
    const postedBill = async (billNo: string, accountId: string) => {
      const res = await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
        partyId: w.mhVendorId, billNo, billDate: '2026-12-03', projectId: w.projectId, placeOfSupply: '23',
        lines: [{ description: 'Needle vibrator', hsnSac: '8430', accountId, qty: '1', unit: 'nos', ratePaise: 40_000_00, gstBps: 1800 }],
      });
      const bill = ok(res, 201);
      ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: bill.id }, { filename: 'bill.jpg', content: SAMPLE.jpeg }), 201);
      for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, u, 'POST', `/api/purchase-bills/${bill.id}/${action}`, {}));
      return bill.id as string;
    };
    const writeOff = async (assetId: string) => {
      const wo = ok(await call(w.app, w.manager, 'POST', '/api/asset-writeoffs', { assetId, writeoffDate: '2026-12-11', qty: 1, reason: 'stolen', note: 'Gone from the store' }), 201);
      ok(await photo(w.manager, 'asset_writeoff', wo.id), 201);
      ok(await call(w.app, w.manager, 'POST', `/api/asset-writeoffs/${wo.id}/submit`, {}));
      return ok(await call(w.app, w.owner, 'POST', `/api/asset-writeoffs/${wo.id}/approve`, {}));
    };
    const direct = (over: Record<string, unknown>) => ({
      source: 'direct', name: 'Needle vibrator', category: 'machinery', qty: 1, costPaise: 40_000_00, acquiredOn: '2026-12-03', projectId: w.projectId,
      custodianType: 'user', custodianUserId: w.supervisor.id, ...over,
    });
    const machineryHire = (await call(w.app, w.accountant, 'GET', '/api/accounts')).json().find((a: { systemKey: string | null }) => a.systemKey === '5400').id as string;

    // Bought on a bill charged to 5400 Machinery Hire: the cost is already expensed.
    const expensedBill = await postedBill('VB-1', machineryHire);
    const expensed = ok(await call(w.app, w.manager, 'POST', '/api/assets', direct({ purchaseBillId: expensedBill })), 201);
    expect(expensed).toMatchObject({ capitalised: true, costInBooks: false });
    const p1 = await writeOff(expensed.id);
    expect(p1.journalEntryId).toBeNull();

    // Claiming the cost is in 1210 needs the ledger to hold it (the mixer's ₹85,000 left on write-off above).
    expect(code(await call(w.app, w.manager, 'POST', '/api/assets', direct({ costInBooks: true })))).toBe('NOT_IN_BOOKS');

    // Bought on a bill to 1210 Plant & Machinery: the write-off credits 1210.
    const capitalBill = await postedBill('VB-2', w.A['1210']!);
    const capital = ok(await call(w.app, w.manager, 'POST', '/api/assets', direct({ purchaseBillId: capitalBill, costInBooks: false })), 201);
    expect(capital.costInBooks).toBe(true);
    const p2 = await writeOff(capital.id);
    expect(await entryLines(w.db, p2.journalEntryId)).toEqual([
      { code: '1210', debit: 0, credit: 40_000_00, partyId: null, projectId: w.projectId },
      { code: '5640', debit: 40_000_00, credit: 0, partyId: null, projectId: w.projectId },
    ]);
  });
});

describe('site pick lists', () => {
  it('gives supervisors contractors and the people on their site, names only', async () => {
    const c = ok(await call(w.app, w.supervisor, 'GET', '/api/site/contractors'));
    expect(c).toEqual([{ id: w.contractorId, name: 'Ram Civil Works', trade: null }]);
    const people = ok(await call(w.app, w.supervisor, 'GET', `/api/site/people?projectId=${w.projectId}`));
    expect(people.map((p: { role: string }) => p.role).sort()).toEqual(['manager', 'manager', 'owner', 'supervisor']);
    expect(Object.keys(people[0]).sort()).toEqual(['id', 'name', 'role']);
    expect((await call(w.app, w.supervisor, 'GET', `/api/site/people?projectId=${w.otherProjectId}`)).statusCode).toBe(403);
    // Every active site, to send material to.
    expect(ok(await call(w.app, w.supervisor, 'GET', '/api/site/sites')).map((p: { code: string }) => p.code)).toEqual(['P-1', 'P-2']);
  });
});

describe('inventory summary', () => {
  it('gives stock value by site, audits, wastage this month, assets by condition and due check-ins (office roles only)', async () => {
    const s = ok(await call(w.app, w.manager, 'GET', '/api/inventory/summary?asOf=2026-12-12'));
    const p1 = s.stockByProject.find((p: { projectId: string }) => p.projectId === w.projectId);
    const [row] = await w.db.execute<{ v: string }>(sql`select coalesce(sum(value_paise), 0)::text as v from stock_movements where project_id = ${w.projectId}`).then((r) => r.rows);
    expect(p1.valuePaise).toBe(Number(row!.v));
    expect(s.wastageMtd.count).toBe(2); // the cancelled one is left out
    expect(s.wastageMtd.valuePaise).toBe(2000_00 + 800_00);
    expect(s.assets.byCondition.written_off).toBe(3); // the mixer and the two vibrators
    expect(s.assets.byCondition.active).toBe(1);
    expect(s.recoveries).toEqual({ count: 1, totalPaise: 900_00 });
    expect((await call(w.app, w.supervisor, 'GET', '/api/inventory/summary')).statusCode).toBe(403);
  });

  it('every step lands in the audit log', async () => {
    const rows = await w.db.select({ entity: auditLog.entity }).from(auditLog);
    const entities = new Set(rows.map((r) => r.entity));
    for (const e of ['wastage_logs', 'stock_audits', 'stock_transfers', 'site_assets', 'asset_writeoffs', 'contractor_recoveries']) expect(entities).toContain(e);
  });

});
