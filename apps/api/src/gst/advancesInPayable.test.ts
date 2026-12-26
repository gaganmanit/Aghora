import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gstMonthSummary } from './routes.js';
import { billWorld, type BillWorld } from '../test/fixtures.js';
import { adjustedAdvance, clientReceipt, inputBill, markedAdvance, outputInvoice } from '../test/gst.js';

/**
 * Pass 10, 1.4 (research A2): GST on advances is in the month's liability, and setting it off
 * against the invoice later does not tax it twice. Receipts still to be marked are listed.
 */
let w: BillWorld;
let advanceId: string;

beforeAll(async () => {
  w = await billWorld();
  // October: a ₹1,18,000 advance including 18% (intra-state), marked; no invoice.
  advanceId = (await markedAdvance(w, await clientReceipt(w, '2026-10-05', 11_800_000))).id;
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('tax on advances in the payable', () => {
  it('advance adds its tax to the month', async () => {
    const oct = await gstMonthSummary(w.db, '2026-10');
    expect(oct.payable.invoicesPaise).toBe(0);
    expect(oct.payable.advancesReceivedPaise).toBe(1_800_000);
    expect(oct.payable.liabilityPaise).toBe(1_800_000);
    expect(oct.payable.cashPaise).toBe(1_800_000);
    expect(oct.netPayablePaise).toBe(1_800_000);
    expect(oct.books.advances.received).toEqual({ cgst: 900_000, sgst: 900_000, igst: 0 });
  });

  it('adjusting next month does not tax it twice', async () => {
    const inv = await outputInvoice(w, '2026-11-10', 10_000_000, 1800);
    await adjustedAdvance(w, advanceId, inv, 10_000_000, '2026-11-10');
    const nov = await gstMonthSummary(w.db, '2026-11');
    expect(nov.payable.invoicesPaise).toBe(1_800_000);
    expect(nov.payable.advancesAdjustedPaise).toBe(1_800_000);
    expect(nov.payable.liabilityPaise).toBe(0);
    expect(nov.payable.cashPaise).toBe(0);
  });

  it('unmarked receipts are listed', async () => {
    await clientReceipt(w, '2026-12-03', 5_900_000);
    const dec = await gstMonthSummary(w.db, '2026-12');
    expect(dec.unmarkedReceipts).toHaveLength(1);
    expect(dec.unmarkedReceipts[0]).toMatchObject({ partyId: w.gstClientId, amountPaise: 5_900_000, date: '2026-12-03' });
    // A marked receipt of the month is not listed, nor one of another month.
    expect((await gstMonthSummary(w.db, '2026-10')).unmarkedReceipts).toHaveLength(0);
  });

  it('the three lines add up', async () => {
    // December: the unmarked receipt is marked, an invoice is raised, part of it set off, and input taken.
    const adv = await markedAdvance(w, (await gstMonthSummary(w.db, '2026-12')).unmarkedReceipts[0]!.voucherId);
    const inv = await outputInvoice(w, '2026-12-15', 20_000_000, 1800);
    await adjustedAdvance(w, adv.id, inv, 2_000_000, '2026-12-15');
    await inputBill(w, 'DEC-IN', '2026-12-16', 5_000_000, 1800);
    const p = (await gstMonthSummary(w.db, '2026-12')).payable;
    expect(p.invoicesPaise).toBe(3_600_000);
    expect(p.advancesReceivedPaise).toBe(900_000);
    expect(p.advancesAdjustedPaise).toBe(360_000);
    expect(p.invoicesPaise + p.advancesReceivedPaise - p.advancesAdjustedPaise).toBe(p.liabilityPaise);
    expect(p.creditUsedPaise).toBe(900_000);
    expect(p.liabilityPaise - p.creditUsedPaise).toBe(p.cashPaise);
  });
});
