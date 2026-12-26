import { and, asc, between, eq, inArray, isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { salesCreditNoteLines, salesCreditNotes, salesInvoiceLines, salesInvoices } from '../db/schema/bills.js';
import { gstAdvanceAdjustments, gstAdvances } from '../db/schema/gst.js';
import { bookingReceipts } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { monthRange } from '../reports/gst-summary.js';

/** B2C invoices above this value (inter-state) are reported invoice-wise in Table 5 (B2CL): ₹1 lakh from Aug 2024. */
export const B2CL_THRESHOLD_PAISE = 10_000_000;

interface RateRow {
  gstBps: number;
  taxablePaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
}

const addTo = (rows: RateRow[], l: RateRow) => {
  const r = rows.find((x) => x.gstBps === l.gstBps);
  if (r) {
    r.taxablePaise += l.taxablePaise;
    r.igstPaise += l.igstPaise;
    r.cgstPaise += l.cgstPaise;
    r.sgstPaise += l.sgstPaise;
  } else rows.push({ ...l });
};

/**
 * A GSTR-1 style outward summary of a month from posted sales invoices (cancelled ones count in
 * the document summary only): B2B invoice-wise (Table 4A), B2C large (5A), B2C small by place
 * of supply and rate (7), HSN/SAC summary (12, B2B and B2C apart), documents issued (13: invoices
 * and receipt vouchers), and tax on advances
 * received (11A) and adjusted (11B) from the GST-on-advances register (approved entries only).
 *
 * Review I-5: posted credit notes of the month (by note date) are table 9B, note-wise and
 * rate-wise: CDNR for a buyer with a GSTIN; for others, CDNUR when the invoice was B2C large, else
 * netted into B2C others by place of supply and rate, as the portal asks. Every note is also netted
 * into the HSN summary by service code and rate, so the totals agree with the GSTR-3B working.
 */
export async function gstr1Summary(db: DbOrTx, period: string) {
  const { from, to } = monthRange(period);
  const invoices = await db
    .select()
    .from(salesInvoices)
    .where(and(isNotNull(salesInvoices.docNo), between(salesInvoices.invoiceDate, from, to)))
    .orderBy(asc(salesInvoices.docNo));
  // Pass 13, 2.7: a bill of supply (land, no GST) is reported only in table 8, as a non-GST supply.
  const posted = invoices.filter((i) => i.status === 'posted' && i.documentKind === 'tax_invoice');
  const billsOfSupply = invoices.filter((i) => i.status === 'posted' && i.documentKind === 'bill_of_supply');
  type SupplyKind = 'intra_registered' | 'intra_unregistered' | 'inter_registered' | 'inter_unregistered';
  const exemptMap = new Map<SupplyKind, { supply: SupplyKind; nilPaise: number; exemptPaise: number; nonGstPaise: number }>();
  for (const b of billsOfSupply) {
    const supply: SupplyKind = `${b.interState ? 'inter' : 'intra'}_${b.recipientGstin ? 'registered' : 'unregistered'}`;
    const e = exemptMap.get(supply) ?? { supply, nilPaise: 0, exemptPaise: 0, nonGstPaise: 0 };
    e.nonGstPaise += b.taxablePaise;
    exemptMap.set(supply, e);
  }
  const SUPPLY_ORDER: SupplyKind[] = ['inter_registered', 'intra_registered', 'inter_unregistered', 'intra_unregistered'];
  const exemptRows = SUPPLY_ORDER.flatMap((k) => (exemptMap.has(k) ? [exemptMap.get(k)!] : []));
  const lines = posted.length
    ? await db.select().from(salesInvoiceLines).where(inArray(salesInvoiceLines.invoiceId, posted.map((i) => i.id)))
    : [];
  const linesOf = new Map<string, typeof lines>();
  for (const l of lines) linesOf.set(l.invoiceId, [...(linesOf.get(l.invoiceId) ?? []), l]);

  const b2b: Array<{ invoiceId: string; invoiceNo: string; date: string; recipientName: string | null; gstin: string; placeOfSupply: string; reverseCharge: 'N'; valuePaise: number; rates: RateRow[] }> = [];
  const b2cl: Array<{ invoiceId: string; invoiceNo: string; date: string; placeOfSupply: string; valuePaise: number; rates: RateRow[] }> = [];
  const b2csMap = new Map<string, { placeOfSupply: string; type: 'intra' | 'inter' } & RateRow>();
  // Pass 10, 1.6: table 12 is split by buyer (with a GSTIN, and all others), as the portal has it now.
  type HsnRow = { sac: string; gstBps: number; count: number } & Omit<RateRow, 'gstBps'>;
  const hsnB2bMap = new Map<string, HsnRow>();
  const hsnB2cMap = new Map<string, HsnRow>();

  for (const inv of posted) {
    const rates: RateRow[] = [];
    for (const l of linesOf.get(inv.id) ?? []) {
      const row = { gstBps: l.gstBps, taxablePaise: l.taxablePaise, igstPaise: l.igstPaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise };
      addTo(rates, row);
      const hsnMap = inv.recipientGstin ? hsnB2bMap : hsnB2cMap;
      const hk = `${l.sac}|${l.gstBps}`;
      const h = hsnMap.get(hk) ?? { sac: l.sac, gstBps: l.gstBps, count: 0, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
      h.count += 1;
      h.taxablePaise += l.taxablePaise;
      h.igstPaise += l.igstPaise;
      h.cgstPaise += l.cgstPaise;
      h.sgstPaise += l.sgstPaise;
      hsnMap.set(hk, h);
    }
    rates.sort((a, b) => a.gstBps - b.gstBps);
    if (inv.recipientGstin) {
      b2b.push({ invoiceId: inv.id, invoiceNo: inv.docNo!, date: inv.invoiceDate, recipientName: inv.recipientName, gstin: inv.recipientGstin, placeOfSupply: inv.placeOfSupply, reverseCharge: 'N', valuePaise: inv.totalPaise, rates });
    } else if (inv.interState && inv.totalPaise > B2CL_THRESHOLD_PAISE) {
      b2cl.push({ invoiceId: inv.id, invoiceNo: inv.docNo!, date: inv.invoiceDate, placeOfSupply: inv.placeOfSupply, valuePaise: inv.totalPaise, rates });
    } else {
      for (const r of rates) {
        const k = `${inv.placeOfSupply}|${r.gstBps}`;
        const e = b2csMap.get(k) ?? { placeOfSupply: inv.placeOfSupply, type: inv.interState ? 'inter' : 'intra', gstBps: r.gstBps, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
        e.taxablePaise += r.taxablePaise;
        e.igstPaise += r.igstPaise;
        e.cgstPaise += r.cgstPaise;
        e.sgstPaise += r.sgstPaise;
        b2csMap.set(k, e);
      }
    }
  }

  // Table 13: one row per numbered series issued in the month. Pass 10, 1.6: receipt vouchers made
  // by booking receipts (posted or cancelled after posting) count too; a draft has no number yet.
  const receipts = await db
    .select({ docNo: vouchers.docNo, status: vouchers.status })
    .from(bookingReceipts)
    .innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
    .where(and(isNotNull(vouchers.docNo), inArray(vouchers.status, ['posted', 'cancelled']), inArray(bookingReceipts.kind, ['token', 'payment']), between(vouchers.date, from, to)));
  const series = (nature: string, docs: Array<{ docNo: string | null; status: string }>) => {
    const numbers = docs.map((d) => d.docNo!).sort((a, b) => seq(a) - seq(b));
    return numbers.length ? [{ nature, from: numbers[0]!, to: numbers[numbers.length - 1]!, total: docs.length, cancelled: docs.filter((d) => d.status === 'cancelled').length }] : [];
  };
  // Pass 10, 2.2: sales credit notes issued in the month (table 9B), numbered once approved.
  const notes = await db
    .select({ id: salesCreditNotes.id, docNo: salesCreditNotes.docNo, status: salesCreditNotes.status, date: salesCreditNotes.noteDate, invoiceId: salesCreditNotes.invoiceId, invoiceInterState: salesInvoices.interState, invoiceTotalPaise: salesInvoices.totalPaise, interState: salesCreditNotes.interState, invoiceNo: salesInvoices.docNo, invoiceDate: salesInvoices.invoiceDate, recipientName: salesInvoices.recipientName, gstin: salesInvoices.recipientGstin, placeOfSupply: salesCreditNotes.placeOfSupply, valuePaise: salesCreditNotes.totalPaise, taxablePaise: salesCreditNotes.taxablePaise, igstPaise: salesCreditNotes.igstPaise, cgstPaise: salesCreditNotes.cgstPaise, sgstPaise: salesCreditNotes.sgstPaise })
    .from(salesCreditNotes)
    .innerJoin(salesInvoices, eq(salesInvoices.id, salesCreditNotes.invoiceId))
    .where(and(isNotNull(salesCreditNotes.docNo), between(salesCreditNotes.noteDate, from, to)))
    .orderBy(asc(salesCreditNotes.docNo));
  // Review I-5: table 9B. A note's table follows its invoice: CDNR (buyer with a GSTIN), CDNUR (the
  // invoice was B2C large), else it is netted into B2C others.
  const postedNotes = notes.filter((n) => n.status === 'posted');
  const noteLines = postedNotes.length
    ? await db.select().from(salesCreditNoteLines).where(inArray(salesCreditNoteLines.creditNoteId, postedNotes.map((n) => n.id)))
    : [];
  const creditNotes = postedNotes.map(({ id, docNo, status: _s, invoiceId, ...n }) => {
    const rates: RateRow[] = [];
    const registered = !!n.gstin;
    const table: 'cdnr' | 'cdnur' | 'b2cs' = registered ? 'cdnr' : n.invoiceInterState && n.invoiceTotalPaise > B2CL_THRESHOLD_PAISE ? 'cdnur' : 'b2cs';
    for (const l of noteLines.filter((x) => x.creditNoteId === id)) {
      const row = { gstBps: l.gstBps, taxablePaise: l.taxablePaise, igstPaise: l.igstPaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise };
      addTo(rates, row);
      // Table 12 net of the note, on the buyer's side.
      const hsnMap = registered ? hsnB2bMap : hsnB2cMap;
      const hk = `${l.sac}|${l.gstBps}`;
      const h = hsnMap.get(hk) ?? { sac: l.sac, gstBps: l.gstBps, count: 0, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
      h.taxablePaise -= l.taxablePaise;
      h.igstPaise -= l.igstPaise;
      h.cgstPaise -= l.cgstPaise;
      h.sgstPaise -= l.sgstPaise;
      hsnMap.set(hk, h);
    }
    rates.sort((a, b) => a.gstBps - b.gstBps);
    if (table === 'b2cs') {
      for (const r of rates) {
        const k = `${n.placeOfSupply}|${r.gstBps}`;
        const e = b2csMap.get(k) ?? { placeOfSupply: n.placeOfSupply, type: n.interState ? 'inter' : 'intra', gstBps: r.gstBps, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
        e.taxablePaise -= r.taxablePaise;
        e.igstPaise -= r.igstPaise;
        e.cgstPaise -= r.cgstPaise;
        e.sgstPaise -= r.sgstPaise;
        b2csMap.set(k, e);
      }
    }
    const { invoiceInterState: _i, invoiceTotalPaise: _t, ...rest } = n;
    return { noteId: id, noteNo: docNo!, invoiceId, ...rest, registered, table, noteType: 'C' as const, rates };
  });
  // Each series is its own row: tax invoices (SI) and bills of supply (BOS).
  const documents = [
    ...series('Invoices for outward supply', invoices.filter((i) => i.documentKind === 'tax_invoice')),
    ...series('Invoices for outward supply', invoices.filter((i) => i.documentKind === 'bill_of_supply')),
    ...series('Receipt voucher', receipts),
    ...series('Credit note', notes),
  ];

  // Table 11: advances received (tax booked in the month) and adjusted against invoices.
  const adv = await db
    .select({ placeOfSupply: gstAdvances.placeOfSupply, gstBps: gstAdvances.gstBps, taxablePaise: gstAdvances.taxablePaise, igstPaise: gstAdvances.igstPaise, cgstPaise: gstAdvances.cgstPaise, sgstPaise: gstAdvances.sgstPaise })
    .from(gstAdvances)
    .innerJoin(vouchers, eq(vouchers.id, gstAdvances.taxVoucherId))
    .where(and(eq(vouchers.status, 'posted'), between(gstAdvances.receivedOn, from, to)));
  const adj = await db
    .select({ placeOfSupply: gstAdvances.placeOfSupply, gstBps: gstAdvances.gstBps, taxablePaise: gstAdvanceAdjustments.taxablePaise, igstPaise: gstAdvanceAdjustments.igstPaise, cgstPaise: gstAdvanceAdjustments.cgstPaise, sgstPaise: gstAdvanceAdjustments.sgstPaise })
    .from(gstAdvanceAdjustments)
    .innerJoin(gstAdvances, eq(gstAdvances.id, gstAdvanceAdjustments.advanceId))
    .innerJoin(vouchers, eq(vouchers.id, gstAdvanceAdjustments.voucherId))
    .where(and(eq(vouchers.status, 'posted'), between(gstAdvanceAdjustments.date, from, to)));
  const byPosRate = (rows: Array<{ placeOfSupply: string } & RateRow>) => {
    const m = new Map<string, { placeOfSupply: string } & RateRow>();
    for (const r of rows) {
      const k = `${r.placeOfSupply}|${r.gstBps}`;
      const e = m.get(k) ?? { placeOfSupply: r.placeOfSupply, gstBps: r.gstBps, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
      e.taxablePaise += r.taxablePaise;
      e.igstPaise += r.igstPaise;
      e.cgstPaise += r.cgstPaise;
      e.sgstPaise += r.sgstPaise;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => a.placeOfSupply.localeCompare(b.placeOfSupply) || a.gstBps - b.gstBps);
  };

  const total = (rows: RateRow[]) =>
    rows.reduce((t, r) => ({ taxablePaise: t.taxablePaise + r.taxablePaise, igstPaise: t.igstPaise + r.igstPaise, cgstPaise: t.cgstPaise + r.cgstPaise, sgstPaise: t.sgstPaise + r.sgstPaise }), { taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 });
  const b2cs = [...b2csMap.values()].sort((a, b) => a.placeOfSupply.localeCompare(b.placeOfSupply) || a.gstBps - b.gstBps);
  const sortHsn = (m: Map<string, HsnRow>) => [...m.values()].sort((a, b) => a.sac.localeCompare(b.sac) || a.gstBps - b.gstBps);
  const hsnB2b = sortHsn(hsnB2bMap);
  const hsnB2c = sortHsn(hsnB2cMap);
  // The sum of the two, for older readers.
  const hsnSum = new Map<string, HsnRow>();
  for (const h of [...hsnB2b, ...hsnB2c]) {
    const k = `${h.sac}|${h.gstBps}`;
    const e = hsnSum.get(k) ?? { sac: h.sac, gstBps: h.gstBps, count: 0, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
    e.count += h.count;
    e.taxablePaise += h.taxablePaise;
    e.igstPaise += h.igstPaise;
    e.cgstPaise += h.cgstPaise;
    e.sgstPaise += h.sgstPaise;
    hsnSum.set(k, e);
  }
  const hsn = sortHsn(hsnSum);
  return {
    period,
    b2b,
    b2cl,
    b2cs,
    hsn,
    hsnB2b,
    hsnB2c,
    documents,
    /** Pass 13, 2.7: table 8, nil rated, exempted and non-GST supplies; a bill of supply for land is non-GST (CA to confirm). */
    exemptNonGst: { rows: exemptRows, billsOfSupply: billsOfSupply.length },
    /** Table 9B: posted credit notes of the month, note-wise and rate-wise, with the table each goes in. */
    creditNotes,
    advancesReceived: byPosRate(adv),
    advancesAdjusted: byPosRate(adj),
    totals: {
      b2b: total(b2b.flatMap((i) => i.rates)),
      b2cl: total(b2cl.flatMap((i) => i.rates)),
      b2cs: total(b2cs),
      /** Review I-5: net of the month's credit notes, so it agrees with the GSTR-3B working's output tax. */
      all: total(hsn.map((h) => ({ ...h }))),
      creditNotes: total(creditNotes.flatMap((n) => n.rates)),
      invoiceCount: posted.length,
      exemptNonGst: exemptRows.reduce((t, r) => t + r.nilPaise + r.exemptPaise + r.nonGstPaise, 0),
    },
  };
}

/** Sequence of a document number "SI/26-27/0012" → 12. */
function seq(docNo: string): number {
  const m = /(\d+)$/.exec(docNo);
  return m ? Number(m[1]) : 0;
}
