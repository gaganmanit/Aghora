import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { gstSummary } from '../reports/gst-summary.js';
import { createDebitNote } from './debitNotes.js';
import { backendPid, waitForBlocked } from '../test/locks.js';
import { parties } from '../db/schema/masters.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let itemId: string;
let bill: { id: string; lines: Array<{ id?: string; lineNo: number }>; [k: string]: unknown };
let billLineId: string;
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);

/** Submit, verify and approve a debit note; returns it posted. */
async function approve(id: string) {
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    read(await go(user, 'POST', `/api/debit-notes/${id}/${action}`, {}));
  }
  return read(await go(w.accountant, 'GET', `/api/debit-notes/${id}`));
}
const note = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
  go(w.accountant, 'POST', '/api/debit-notes', { billId: bill.id, date: '2026-12-10', reason: 'Damaged bags returned', lines, supplierNoteNo: 'SC-CN-1', supplierNoteDate: '2026-12-10', ...extra });
const stockOf = async (sourceId: string) =>
  (await w.db.select({ qty: stockMovements.qty, value: stockMovements.valuePaise, type: stockMovements.type }).from(stockMovements).where(and(eq(stockMovements.sourceType, 'debit_note'), eq(stockMovements.sourceId, sourceId))));

/** 200 cement bags at ₹380 + 18% in-state, ordered, received at site and billed against the order. */
beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  const grni = (await systemAccount(w.db, '2170')).id;
  itemId = read(await go(w.accountant, 'POST', '/api/items', { code: 'DN-CEM', name: 'Cement PPC for debit notes', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId, ratePaise: 38_000, gstBps: 1800, preferredRank: 1, validFrom: '2026-12-01' }), 201);
  let po = read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: '2026-12-01', lines: [{ itemId, qty: '200', ratePaise: 38_000, gstBps: 1800 }] }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) po = read(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${action}`, {}));
  const grn = read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: '2026-12-02', lines: [{ poLineId: po.lines[0].id, receivedQty: '200' }] }), 201);
  read(await go(w.supervisor, 'POST', `/api/grns/${grn.id}/submit`, {}));
  const draft = read(await go(w.accountant, 'POST', '/api/purchase-bills', {
    partyId: w.vendorId, projectId: w.projectId, billNo: 'SC-501', billDate: '2026-12-03', placeOfSupply: '23', purchaseOrderId: po.id,
    lines: [{ description: 'Cement PPC', hsnSac: '2523', accountId: grni, qty: '200', unit: 'bag', ratePaise: 38_000, gstBps: 1800, poLineId: po.lines[0].id }],
  }), 201);
  read(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: draft.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) read(await go(actor, 'POST', `/api/purchase-bills/${draft.id}/${action}`, {}));
  bill = read(await go(w.accountant, 'GET', `/api/purchase-bills/${draft.id}`));
  billLineId = (bill.lines[0] as { id: string }).id;
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('supplier debit note', () => {
  let returned: { id: string; journalEntryId: string; docNo: string };

  it('return 20 damaged bags', async () => {
    const draft = read(await note([{ billLineId, qty: '20' }]), 201);
    expect(draft).toMatchObject({ status: 'draft', taxablePaise: 760_000, cgstPaise: 68_400, sgstPaise: 68_400, totalPaise: 896_800 });
    // Maker-checker: the maker does not verify.
    read(await go(w.accountant, 'POST', `/api/debit-notes/${draft.id}/submit`, {}));
    expect(read(await go(w.accountant, 'POST', `/api/debit-notes/${draft.id}/verify`, {}), 403).code).toBe('SELF_VERIFY');
    read(await go(w.manager, 'POST', `/api/debit-notes/${draft.id}/verify`, {}));
    read(await go(w.owner, 'POST', `/api/debit-notes/${draft.id}/approve`, {}));
    returned = read(await go(w.accountant, 'GET', `/api/debit-notes/${draft.id}`));
    expect(returned.docNo).toBe('DN/26-27/00001');
    const lines = await entryLines(w.db, returned.journalEntryId);
    expect(lines.map((l) => [l.code, l.debit, l.credit])).toEqual([
      ['1170', 0, 68_400],
      ['1171', 0, 68_400],
      ['1195', 0, 760_000],
      ['2110', 896_800, 0],
    ]);
    expect(lines.find((l) => l.code === '2110')!.partyId).toBe(w.vendorId);
    expect(lines.find((l) => l.code === '1195')!.projectId).toBe(w.projectId);
    expect(await stockOf(returned.id)).toEqual([{ qty: '-20.000', value: -760_000, type: 'ADJUSTMENT' }]);
    const after = read(await go(w.accountant, 'GET', `/api/purchase-bills/${bill.id}`));
    expect(after.debitNotes).toEqual([expect.objectContaining({ id: returned.id, docNo: 'DN/26-27/00001', totalPaise: 896_800, status: 'posted' })]);
    expect(after.debitNotesPaise).toBe(896_800);
    expect(after.tdsPaise).toBe(bill.tdsPaise);
  });

  it('cannot return more than billed', async () => {
    const res = read(await note([{ billLineId, qty: '190' }]), 422);
    expect(res.code).toBe('DEBIT_NOTE_EXCEEDS_BILL');
    expect(res.message).toBe(ERROR_MESSAGES.DEBIT_NOTE_EXCEEDS_BILL('Line 1'));
    const rest = read(await note([{ billLineId, qty: '180' }]), 201);
    read(await go(w.accountant, 'POST', `/api/debit-notes/${rest.id}/discard`, {}));
  });

  it('price claim moves no stock', async () => {
    const claim = read(await note([{ billLineId, taxablePaise: 100_000 }], { reason: 'Rate cut agreed by phone' }), 201);
    const posted = await approve(claim.id);
    expect(posted.docNo).toBe('DN/26-27/00002');
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines.map((l) => [l.code, l.debit, l.credit])).toEqual([
      ['1170', 0, 9_000],
      ['1171', 0, 9_000],
      ['2110', 118_000, 0],
      ['5100', 0, 100_000],
    ]);
    expect(await stockOf(claim.id)).toEqual([]);
  });

  it('a line needs a quantity or an amount, and the bill must be approved', async () => {
    expect(read(await note([{ billLineId }]), 400).code).toBe('VALIDATION');
    const draftBill = read(await go(w.accountant, 'POST', '/api/purchase-bills', {
      partyId: w.vendorId, projectId: w.projectId, billNo: 'SC-DRAFT', billDate: '2026-12-03', placeOfSupply: '23', openGrnNote: 'Freight',
      lines: [{ description: 'Freight', accountId: w.A['5100'], qty: '1', unit: 'trip', ratePaise: 100_000, gstBps: 0 }],
    }), 201);
    const res = read(await go(w.accountant, 'POST', '/api/debit-notes', { billId: draftBill.id, date: '2026-12-10', reason: 'Too early', lines: [{ billLineId: draftBill.lines[0].id, taxablePaise: 100 }] }), 422);
    expect(res.code).toBe('DEBIT_NOTE_BILL_NOT_POSTED');
  });

  it('cancel reverses it', async () => {
    const res = read(await go(w.owner, 'POST', `/api/debit-notes/${returned.id}/cancel`, { comment: 'Supplier took the bags back unpaid', date: '2026-12-12' }));
    expect(res.status).toBe('cancelled');
    expect((await stockOf(returned.id)).map((m) => m.qty).sort()).toEqual(['-20.000', '20.000']);
    const after = read(await go(w.accountant, 'GET', `/api/purchase-bills/${bill.id}`));
    expect(after.debitNotesPaise).toBe(118_000);
    // The 20 bags can be returned again once the first note is cancelled.
    read(await note([{ billLineId, qty: '20' }]), 201);
    // The bill itself waits until its notes are gone.
    const billCancel = read(await go(w.owner, 'POST', `/api/purchase-bills/${bill.id}/cancel`, { comment: 'Wrong supplier' }), 409);
    expect(billCancel.code).toBe('BILL_HAS_DEBIT_NOTES');
  });

  it('the GST summary deducts debit notes and ties to the ledger', async () => {
    // Posted in December: the bill (CGST ₹6,840 at 200 bags), the price claim, and the cancelled
    // return with its reversal. The summary's input credit is what 1170-1172 hold for the month.
    const ledger = async (code: string) => {
      const id = (await systemAccount(w.db, code)).id;
      const r = await w.db.execute(sql`select coalesce(sum(l.debit_paise - l.credit_paise), 0)::bigint as n from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account_id = ${id} and e.date between '2026-12-01' and '2026-12-31'`);
      return Number(r.rows[0]!.n);
    };
    const summary = await gstSummary(w.db, '2026-12');
    expect(summary.input.totals).toEqual({ cgst: await ledger('1170'), sgst: await ledger('1171'), igst: await ledger('1172') });
    expect(summary.input.totals.cgst).toBeLessThan(684_000);
    expect(summary.debitNotes.totals.cgst).toBe(684_000 - summary.input.totals.cgst);
    const csv = await go(w.accountant, 'GET', '/api/reports/gst-summary?month=2026-12&format=csv');
    expect(csv.body).toMatch(/\ndebit_notes,18,cgst,/);
  });

  it('a return takes goods out of stock at the order rate, and the rest of the bill rate goes to materials', async () => {
    // Ordered at ₹380, billed at ₹400 (₹200 variance in 5100), all 10 bags returned.
    const grni = (await systemAccount(w.db, '2170')).id;
    let po = read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: '2026-12-01', lines: [{ itemId, qty: '10', ratePaise: 38_000, gstBps: 1800 }] }), 201);
    for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) po = read(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${action}`, {}));
    const grn = read(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: '2026-12-02', lines: [{ poLineId: po.lines[0].id, receivedQty: '10' }] }), 201);
    read(await go(w.supervisor, 'POST', `/api/grns/${grn.id}/submit`, {}));
    const draft = read(await go(w.accountant, 'POST', '/api/purchase-bills', {
      partyId: w.vendorId, projectId: w.projectId, billNo: 'SC-777', billDate: '2026-12-03', placeOfSupply: '23', purchaseOrderId: po.id,
      lines: [{ description: 'Cement PPC', hsnSac: '2523', accountId: grni, qty: '10', unit: 'bag', ratePaise: 40_000, gstBps: 1800, poLineId: po.lines[0].id }],
    }), 201);
    read(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: draft.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
    read(await go(w.accountant, 'POST', `/api/purchase-bills/${draft.id}/submit`, {}));
    read(await go(w.manager, 'POST', `/api/purchase-bills/${draft.id}/verify`, {}));
    read(await go(w.owner, 'POST', `/api/purchase-bills/${draft.id}/approve`, { comment: 'Supplier price went up' }));
    const dear = read(await go(w.accountant, 'GET', `/api/purchase-bills/${draft.id}`));
    const back = read(await go(w.accountant, 'POST', '/api/debit-notes', { billId: dear.id, date: '2026-12-10', reason: 'All bags returned', supplierNoteNo: 'SC-CN-9', supplierNoteDate: '2026-12-10', lines: [{ billLineId: dear.lines[0].id, qty: '10' }] }), 201);
    const posted = await approve(back.id);
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines.filter((l) => l.code === '1195').map((l) => [l.debit, l.credit])).toEqual([[0, 380_000]]);
    expect(lines.filter((l) => l.code === '5100').map((l) => [l.debit, l.credit])).toEqual([[0, 20_000]]);
    expect(await stockOf(back.id)).toEqual([{ qty: '-10.000', value: -380_000, type: 'ADJUSTMENT' }]);
  });

  it('two notes written at the same moment cannot take more than the line billed', async () => {
    // 180 of the first bill's 200 bags are still free (the draft return above takes 20): each
    // note alone fits, both together do not. The first holds the bill until it commits.
    const input = { billId: bill.id, date: '2026-12-10', reason: 'Damaged bags returned', lines: [{ billLineId, qty: '100' }] };
    let second!: Promise<{ statusCode: number; body: string; json(): any }>;
    const first = await w.db.transaction(async (tx) => {
      const made = await createDebitNote(tx, input, { id: w.accountant.id, role: 'accountant' });
      const holder = await backendPid(tx);
      second = note(input.lines);
      await waitForBlocked(w.db, { by: holder, what: 'the second debit note' });
      return made;
    });
    expect(read(await second, 422).code).toBe('DEBIT_NOTE_EXCEEDS_BILL');
    // Discard the one that was saved, so later tests start from the same place.
    read(await go(w.accountant, 'POST', `/api/debit-notes/${first.id}/discard`, {}));
  });

  it('cannot be dated after today', async () => {
    const res = read(await note([{ billLineId, taxablePaise: 1_000 }], { date: '2099-01-05' }), 422);
    expect(res).toEqual({ code: 'FUTURE_DATE', message: ERROR_MESSAGES.DEBIT_NOTE_FUTURE_DATE });
  });

  it('respects the period lock', async () => {
    const late = read(await note([{ billLineId, taxablePaise: 1_000 }], { date: '2026-12-15' }), 201);
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify']] as const) read(await go(user, 'POST', `/api/debit-notes/${late.id}/${action}`, {}));
    read(await go(w.owner, 'POST', '/api/periods/2026-12/lock', {}));
    expect(read(await go(w.owner, 'POST', `/api/debit-notes/${late.id}/approve`, {}), 422).code).toBe('PERIOD_LOCKED');
  });
});
