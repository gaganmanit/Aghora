import { and, asc, between, eq, sql, type SQLWrapper } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { debitNoteLines, debitNotes, purchaseBillLines, purchaseBills, salesInvoiceLines, salesInvoices } from '../db/schema/bills.js';
import { raBillLines, raBills } from '../db/schema/contracts.js';
import { itc180, type Itc180 } from './itc180.js';

export const GST_HEADS = ['cgst', 'sgst', 'igst'] as const;
export type GstHead = (typeof GST_HEADS)[number];
export type HeadAmounts = Record<GstHead, number>;

export interface GstRateRow {
  gstBps: number;
  head: GstHead;
  /** Taxable value of the lines that carry this head. CGST and SGST rows of a rate show the same value: do not add them. */
  taxablePaise: number;
  taxPaise: number;
}

export interface GstSide {
  rows: GstRateRow[];
  totals: HeadAmounts;
}

export interface GstUtilisation {
  /** The credit head used ... */
  from: GstHead;
  /** ... against this liability head. */
  to: GstHead;
  paise: number;
}

export interface GstSummary {
  month: string;
  output: GstSide;
  /** Input credit net of the month's debit notes (so it ties to 1170-1172). */
  input: GstSide;
  /** Input credit given back on the month's posted debit notes, already taken off `input`. */
  debitNotes: GstSide;
  utilisation: GstUtilisation[];
  netPayable: HeadAmounts;
  carryForward: HeadAmounts;
  /**
   * Pass 8, 1.5: credit lines shown on their own, each "CA to confirm the month". They do not
   * change `netPayable` (the debit-note shortfall is already in it, as Pass 7 worked it out).
   */
  itcLines: GstItcLine[];
  /** The bills behind the Rule 37 lines. */
  rule37: Itc180;
}

export const ITC_LINE_NOTE = 'CA to confirm the month';
export interface GstItcLine {
  key: 'rule37_reverse' | 'rule37_take_back' | 'debit_note_reversal';
  label: string;
  paise: number;
  note: typeof ITC_LINE_NOTE;
  heads?: HeadAmounts;
}

const zero = (): HeadAmounts => ({ cgst: 0, sgst: 0, igst: 0 });

/** [first day, last day] of a YYYY-MM month. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

interface LineRow {
  gstBps: number;
  interState: boolean;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
}

const sum = (col: SQLWrapper) => sql<number>`coalesce(sum(${col}), 0)::bigint`.mapWith(Number);

/** Folds line sums into rows per (rate, head): an inter-state document is IGST, otherwise CGST + SGST. */
function side(lines: LineRow[]): GstSide {
  const map = new Map<string, GstRateRow>();
  const totals = zero();
  const add = (gstBps: number, head: GstHead, taxable: number, tax: number) => {
    const key = `${gstBps}/${head}`;
    const row = map.get(key) ?? { gstBps, head, taxablePaise: 0, taxPaise: 0 };
    row.taxablePaise += taxable;
    row.taxPaise += tax;
    map.set(key, row);
    totals[head] += tax;
  };
  for (const l of lines) {
    if (l.interState) add(l.gstBps, 'igst', l.taxable, l.igst);
    else {
      add(l.gstBps, 'cgst', l.taxable, l.cgst);
      add(l.gstBps, 'sgst', l.taxable, l.sgst);
    }
  }
  const order = (h: GstHead) => GST_HEADS.indexOf(h);
  const rows = [...map.values()].sort((a, b) => a.gstBps - b.gstBps || order(a.head) - order(b.head));
  return { rows, totals };
}

/**
 * Sets input credit against output liability in the order of Rule 88A: (1) IGST credit
 * against IGST liability; (2) CGST credit against CGST and SGST credit against SGST;
 * (3) remaining IGST credit against the CGST then SGST shortfall; (4) remaining CGST and
 * SGST credit against the remaining IGST liability. CGST and SGST never cross. Returns
 * what is still payable and the unused credit.
 *
 * A head's credit is negative when the month's debit notes give back more input tax than the
 * month's bills took (goods returned in a later month than the bill). That shortfall is a
 * reversal of credit already used: it is added to the head's liability and the credit is taken
 * as 0, so it is paid (or covered by other credit in the order above) and never carried
 * forward as a negative amount (re-review N-3).
 */
export function utilise(liability: HeadAmounts, credit: HeadAmounts) {
  const payable = { ...liability };
  const left = { ...credit };
  for (const h of GST_HEADS) {
    if (left[h] < 0) {
      payable[h] += -left[h];
      left[h] = 0;
    }
  }
  const steps: GstUtilisation[] = [];
  const apply = (from: GstHead, to: GstHead) => {
    const used = Math.min(left[from], payable[to]);
    if (used > 0) {
      left[from] -= used;
      payable[to] -= used;
      steps.push({ from, to, paise: used });
    }
  };
  apply('igst', 'igst');
  apply('cgst', 'cgst');
  apply('sgst', 'sgst');
  apply('igst', 'cgst');
  apply('igst', 'sgst');
  apply('cgst', 'igst');
  apply('sgst', 'igst');
  return { utilisation: steps, netPayable: payable, carryForward: left };
}

/**
 * GST for a month: output tax from posted sales invoices (by invoice date) and input tax
 * from posted purchase bills (by posting date, Pass 10 1.1), ITC-eligible lines only, and from posted RA
 * bills of GST-registered contractors on projects that allow ITC, less the input tax given
 * back on posted debit notes (by note date, ITC-eligible bill lines). Cancelled documents
 * are excluded (only status 'posted' counts).
 */
export async function gstSummary(db: DbOrTx, month: string): Promise<GstSummary> {
  const { from, to } = monthRange(month);
  const out = await db
    .select({
      gstBps: salesInvoiceLines.gstBps,
      interState: salesInvoices.interState,
      taxable: sum(salesInvoiceLines.taxablePaise),
      cgst: sum(salesInvoiceLines.cgstPaise),
      sgst: sum(salesInvoiceLines.sgstPaise),
      igst: sum(salesInvoiceLines.igstPaise),
    })
    .from(salesInvoiceLines)
    .innerJoin(salesInvoices, eq(salesInvoices.id, salesInvoiceLines.invoiceId))
    .where(and(eq(salesInvoices.status, 'posted'), between(salesInvoices.invoiceDate, from, to)))
    .groupBy(salesInvoiceLines.gstBps, salesInvoices.interState)
    .orderBy(asc(salesInvoiceLines.gstBps));
  const inn = await db
    .select({
      gstBps: purchaseBillLines.gstBps,
      interState: purchaseBills.interState,
      taxable: sum(purchaseBillLines.taxablePaise),
      cgst: sum(purchaseBillLines.cgstPaise),
      sgst: sum(purchaseBillLines.sgstPaise),
      igst: sum(purchaseBillLines.igstPaise),
    })
    .from(purchaseBillLines)
    .innerJoin(purchaseBills, eq(purchaseBills.id, purchaseBillLines.billId))
    .where(
      and(
        eq(purchaseBills.status, 'posted'),
        eq(purchaseBillLines.itcEligible, true),
        // Pass 10, 1.1: the posting month, when the books take the credit (CA to confirm on the bill).
        between(purchaseBills.postingDate, from, to),
      ),
    )
    .groupBy(purchaseBillLines.gstBps, purchaseBills.interState)
    .orderBy(asc(purchaseBillLines.gstBps));

  // Contractors' RA bills carry input credit too (Dr 1170-1172 on approval) when the contractor
  // is GST-registered and the project allows ITC.
  const ra = await db
    .select({
      gstBps: raBillLines.gstBps,
      interState: raBills.interState,
      taxable: sum(raBillLines.taxablePaise),
      cgst: sum(raBillLines.cgstPaise),
      sgst: sum(raBillLines.sgstPaise),
      igst: sum(raBillLines.igstPaise),
    })
    .from(raBillLines)
    .innerJoin(raBills, eq(raBills.id, raBillLines.raBillId))
    .where(
      and(
        eq(raBills.status, 'posted'),
        eq(raBills.itcEligible, true),
        eq(raBills.gstRegistered, true),
        between(raBills.billDate, from, to),
      ),
    )
    .groupBy(raBillLines.gstBps, raBills.interState);

  // Debit notes give back input credit (Cr 1170-1172 on approval) for ITC-eligible bill lines,
  // by note date, at the bill line's rate (Pass 7 review I-7).
  const dn = await db
    .select({
      gstBps: purchaseBillLines.gstBps,
      interState: debitNotes.interState,
      taxable: sum(debitNoteLines.taxablePaise),
      cgst: sum(debitNoteLines.cgstPaise),
      sgst: sum(debitNoteLines.sgstPaise),
      igst: sum(debitNoteLines.igstPaise),
    })
    .from(debitNoteLines)
    .innerJoin(debitNotes, eq(debitNotes.id, debitNoteLines.debitNoteId))
    .innerJoin(purchaseBillLines, eq(purchaseBillLines.id, debitNoteLines.billLineId))
    .where(and(eq(debitNotes.status, 'posted'), eq(purchaseBillLines.itcEligible, true), between(debitNotes.date, from, to)))
    .groupBy(purchaseBillLines.gstBps, debitNotes.interState);
  const negate = (l: LineRow): LineRow => ({ ...l, taxable: -l.taxable, cgst: -l.cgst, sgst: -l.sgst, igst: -l.igst });

  const output = side(out);
  const input = side([...inn, ...ra, ...dn.map(negate)]);
  const rule37 = await itc180(db, month);
  return { month, output, input, debitNotes: side(dn), ...utilise(output.totals, input.totals), itcLines: itcLines(input.totals, rule37), rule37 };
}

/**
 * The credit lines of a month: Rule 37 reversals and take-backs, and the debit-note shortfall
 * (re-review N-3: debit notes giving back more credit than the month's bills took at a head).
 */
export function itcLines(input: HeadAmounts, rule37: Itc180): GstItcLine[] {
  const shortfall = { cgst: Math.max(0, -input.cgst), sgst: Math.max(0, -input.sgst), igst: Math.max(0, -input.igst) };
  return [
    { key: 'rule37_reverse', label: 'ITC to reverse: bills unpaid after 180 days (Rule 37)', paise: rule37.reverse.reduce((s, r) => s + r.reversePaise, 0), note: ITC_LINE_NOTE },
    { key: 'rule37_take_back', label: 'ITC you may take back', paise: rule37.takeBack.reduce((s, r) => s + r.takeBackPaise, 0), note: ITC_LINE_NOTE },
    { key: 'debit_note_reversal', label: 'ITC reversed by debit notes', paise: shortfall.cgst + shortfall.sgst + shortfall.igst, note: ITC_LINE_NOTE, heads: shortfall },
  ];
}
