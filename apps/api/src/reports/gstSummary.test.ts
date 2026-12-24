import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postedBill } from '../bills/testing.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { gstSummary, utilise } from './gst-summary.js';

let w: BillWorld;

/**
 * Re-review N-3: a bill of ₹4,000 + 18% (CGST ₹360, SGST ₹360) in September, returned in full
 * by a debit note in October, when no bill takes credit: October's input credit is negative.
 */
beforeAll(async () => {
  w = await billWorld();
  const billId = await postedBill(w, w.contractorId, 'RC-N3', '2026-09-10', 400_000, w.projectId, 1800);
  const bill = (await call(w.app, w.accountant, 'GET', `/api/purchase-bills/${billId}`)).json();
  const dn = await call(w.app, w.accountant, 'POST', '/api/debit-notes', {
    billId, date: '2026-10-05', reason: 'Rate reduced in full', supplierNoteNo: 'RC-CN-1', supplierNoteDate: '2026-10-05',
    lines: [{ billLineId: bill.lines[0].id, taxablePaise: 400_000 }],
  });
  expect(dn.statusCode, dn.body).toBe(201);
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const r = await call(w.app, u, 'POST', `/api/debit-notes/${dn.json().id}/${action}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('GST summary lines', () => {
  it('debit-note shortfall shown as its own line', async () => {
    const s = await gstSummary(w.db, '2026-10');
    expect(s.input.totals).toEqual({ cgst: -36_000, sgst: -36_000, igst: 0 });
    expect(s.itcLines.find((l) => l.key === 'debit_note_reversal')).toEqual({ key: 'debit_note_reversal', label: 'ITC reversed by debit notes', paise: 72_000, note: 'CA to confirm the month', heads: { cgst: 36_000, sgst: 36_000, igst: 0 } });
    // Pass 10, 1.3: September's unused credit is carried into October, and it covers the shortfall.
    // Nothing is carried forward negative.
    expect(s.openingCredit).toEqual({ cgst: 36_000, sgst: 36_000, igst: 0 });
    expect({ netPayable: s.netPayable, carryForward: s.carryForward }).toEqual({
      netPayable: utilise(s.output.totals, { cgst: 0, sgst: 0, igst: 0 }).netPayable,
      carryForward: { cgst: 0, sgst: 0, igst: 0 },
    });
    expect(s.netPayable).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    // Without the carried credit (Pass 7's working), the shortfall would be paid.
    expect(utilise(s.output.totals, s.input.totals).netPayable).toEqual({ cgst: 36_000, sgst: 36_000, igst: 0 });
  });

  it('no shortfall, no line', async () => {
    const s = await gstSummary(w.db, '2026-09');
    expect(s.itcLines.find((l) => l.key === 'debit_note_reversal')!.paise).toBe(0);
  });
});
