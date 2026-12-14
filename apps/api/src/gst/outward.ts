import { and, asc, between, eq, inArray, isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { salesInvoiceLines, salesInvoices } from '../db/schema/bills.js';
import { gstAdvanceAdjustments, gstAdvances } from '../db/schema/gst.js';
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
 * of supply and rate (7), HSN/SAC summary (12), documents issued (13), and tax on advances
 * received (11A) and adjusted (11B) from the GST-on-advances register (approved entries only).
 */
export async function gstr1Summary(db: DbOrTx, period: string) {
  const { from, to } = monthRange(period);
  const invoices = await db
    .select()
    .from(salesInvoices)
    .where(and(isNotNull(salesInvoices.docNo), between(salesInvoices.invoiceDate, from, to)))
    .orderBy(asc(salesInvoices.docNo));
  const posted = invoices.filter((i) => i.status === 'posted');
  const lines = posted.length
    ? await db.select().from(salesInvoiceLines).where(inArray(salesInvoiceLines.invoiceId, posted.map((i) => i.id)))
    : [];
  const linesOf = new Map<string, typeof lines>();
  for (const l of lines) linesOf.set(l.invoiceId, [...(linesOf.get(l.invoiceId) ?? []), l]);

  const b2b: Array<{ invoiceId: string; invoiceNo: string; date: string; recipientName: string | null; gstin: string; placeOfSupply: string; reverseCharge: 'N'; valuePaise: number; rates: RateRow[] }> = [];
  const b2cl: Array<{ invoiceId: string; invoiceNo: string; date: string; placeOfSupply: string; valuePaise: number; rates: RateRow[] }> = [];
  const b2csMap = new Map<string, { placeOfSupply: string; type: 'intra' | 'inter' } & RateRow>();
  const hsnMap = new Map<string, { sac: string; gstBps: number; count: number } & Omit<RateRow, 'gstBps'>>();

  for (const inv of posted) {
    const rates: RateRow[] = [];
    for (const l of linesOf.get(inv.id) ?? []) {
      const row = { gstBps: l.gstBps, taxablePaise: l.taxablePaise, igstPaise: l.igstPaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise };
      addTo(rates, row);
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

  const numbers = invoices.map((i) => i.docNo!).sort((a, b) => seq(a) - seq(b));
  const documents = numbers.length
    ? [{ nature: 'Invoices for outward supply', from: numbers[0]!, to: numbers[numbers.length - 1]!, total: invoices.length, cancelled: invoices.filter((i) => i.status === 'cancelled').length }]
    : [];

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
  const hsn = [...hsnMap.values()].sort((a, b) => a.sac.localeCompare(b.sac) || a.gstBps - b.gstBps);
  return {
    period,
    b2b,
    b2cl,
    b2cs,
    hsn,
    documents,
    advancesReceived: byPosRate(adv),
    advancesAdjusted: byPosRate(adj),
    totals: {
      b2b: total(b2b.flatMap((i) => i.rates)),
      b2cl: total(b2cl.flatMap((i) => i.rates)),
      b2cs: total(b2cs),
      all: total(hsn.map((h) => ({ ...h }))),
      invoiceCount: posted.length,
    },
  };
}

/** Sequence of a document number "SI/26-27/0012" → 12. */
function seq(docNo: string): number {
  const m = /(\d+)$/.exec(docNo);
  return m ? Number(m[1]) : 0;
}
