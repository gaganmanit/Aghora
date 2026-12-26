import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/**
 * Review I-2: the supplier's credit note number and date are needed to approve a debit note only
 * when the note carries GST and the supplier has a GSTIN. An unregistered sand supplier issues no
 * GST credit note, and a nil-tax note has nothing to match in GSTR-2B.
 */
let w: BillWorld;
let localSupplier: string;
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, u, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const steps = [['submit', 'accountant'], ['verify', 'manager'], ['approve', 'owner']] as const;

/** A posted bill of `partyId` for 100 bags at ₹380 and `gstBps`. */
async function postedBill(partyId: string, billNo: string, gstBps: number) {
  const b = await ok(await go(w.accountant, 'POST', '/api/purchase-bills', {
    partyId, billNo, billDate: '2026-12-01', projectId: w.projectId, placeOfSupply: '23',
    lines: [{ description: 'Sand', hsnSac: '2505', accountId: w.A['5100'], qty: '100', unit: 'cft', ratePaise: 38_000, gstBps }],
  }), 201);
  await ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: b.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [a, u] of steps) await ok(await go(w[u], 'POST', `/api/purchase-bills/${b.id}/${a}`, {}));
  return (await ok(await go(w.accountant, 'GET', `/api/purchase-bills/${b.id}`))) as { id: string; lines: Array<{ id: string }> };
}

/** A debit note of ₹7,600 taxable on the bill, taken through submit and verify; returns the approve reply. */
async function approveNote(bill: { id: string; lines: Array<{ id: string }> }) {
  const n = await ok(await go(w.accountant, 'POST', '/api/debit-notes', {
    billId: bill.id, date: '2026-12-15', reason: 'Short supply', lines: [{ billLineId: bill.lines[0]!.id, taxablePaise: 760_000 }],
  }), 201);
  await ok(await go(w.accountant, 'POST', `/api/debit-notes/${n.id}/submit`, {}));
  await ok(await go(w.manager, 'POST', `/api/debit-notes/${n.id}/verify`, {}));
  return { id: n.id as string, res: await go(w.owner, 'POST', `/api/debit-notes/${n.id}/approve`, {}) };
}

beforeAll(async () => {
  w = await billWorld();
  const [p] = await w.db.insert(parties).values({ type: 'vendor', name: 'Bhopal Sand Supply', gstin: null, stateCode: '23' }).returning({ id: parties.id });
  localSupplier = p!.id;
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('supplier credit note on a debit note (I-2)', () => {
  it('an unregistered supplier: approved without a supplier note', async () => {
    const bill = await postedBill(localSupplier, 'BSS-7', 500);
    const { id, res } = await approveNote(bill);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'posted' });
    expect(await ok(await go(w.accountant, 'GET', `/api/debit-notes/${id}`))).toMatchObject({ supplierNoteNeeded: false });
  });

  it('a nil-tax note of a registered supplier: approved without a supplier note', async () => {
    const bill = await postedBill(w.contractorId, 'RCW-NIL', 0);
    const { res } = await approveNote(bill);
    expect(res.statusCode, res.body).toBe(200);
  });

  it('a taxed note of a registered supplier still needs it', async () => {
    const bill = await postedBill(w.contractorId, 'RCW-18', 1800);
    const { id, res } = await approveNote(bill);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'SUPPLIER_NOTE_REQUIRED', message: ERROR_MESSAGES.SUPPLIER_NOTE_REQUIRED });
    expect(await ok(await go(w.accountant, 'GET', `/api/debit-notes/${id}`))).toMatchObject({ supplierNoteNeeded: true });
  });
});
