import { and, asc, between, eq, sql, type SQLWrapper } from 'drizzle-orm';
import type { GstItcOpening } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { getSetting } from '../masters/settings.js';
import { debitNoteLines, debitNotes, purchaseBillLines, purchaseBills, salesCreditNoteLines, salesCreditNotes, salesInvoiceLines, salesInvoices } from '../db/schema/bills.js';
import { raBillLines, raBills } from '../db/schema/contracts.js';
import { gstAdvanceAdjustments, gstAdvances } from '../db/schema/gst.js';
import { vouchers } from '../db/schema/vouchers.js';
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
  /** Pass 10, 1.3: credit carried in from the month before (the chain worked out from the books). */
  openingCredit: HeadAmounts;
  output: GstSide;
  /** Input credit net of the month's debit notes (so it ties to 1170-1172). */
  input: GstSide;
  /** Input credit given back on the month's posted debit notes, already taken off `input`. */
  debitNotes: GstSide;
  /**
   * Pass 10, 1.4: GST on advances by head: tax booked on receipts of the month (posted tax voucher,
   * by date received) and tax set off against invoices in the month (posted set-off voucher, by date).
   */
  advances: { received: HeadAmounts; adjusted: HeadAmounts };
  /** What the credit is set against: output tax plus tax on advances received, less tax on advances set off. */
  liability: HeadAmounts;
  utilisation: GstUtilisation[];
  netPayable: HeadAmounts;
  /** The closing credit: the month's input and the opening credit, less what was used. The next month's opening. */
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
 * Sets input credit against output liability in the order of Rule 88A (review I-6; CA to confirm
 * the split): IGST credit is used in full first, against IGST liability, then against CGST and SGST
 * liability. Only then is CGST credit used (against CGST, then IGST) and SGST credit (against SGST,
 * then IGST). CGST and SGST never cross. Rule 88A lets the IGST credit go to CGST and SGST "in any
 * order and in any amount": it goes first to the part of each that the head's own credit cannot
 * cover (so no cash is paid that credit could have paid), and what is left is split evenly between
 * the two, so the CGST and SGST credit carried forward stay level. Returns what is still payable and
 * the unused credit, by head.
 *
 * A head's credit is negative when the month's debit notes give back more input tax than the
 * month's bills took (goods returned in a later month than the bill). That shortfall is a
 * reversal of credit already used: it is added to the head's liability and the credit is taken
 * as 0, so it is paid (or covered by other credit in the order above) and never carried
 * forward as a negative amount (re-review N-3).
 *
 * A head's liability is negative when the month's credit notes take back more output tax than the
 * month's invoices charged. That excess is taken as 0 payable and added to the head's credit
 * carried forward, as the portal does (review M-3).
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
  for (const h of GST_HEADS) {
    if (payable[h] < 0) {
      left[h] += -payable[h];
      payable[h] = 0;
    }
  }
  const steps: GstUtilisation[] = [];
  const apply = (from: GstHead, to: GstHead, cap = Number.MAX_SAFE_INTEGER) => {
    const used = Math.min(left[from], payable[to], cap);
    if (used > 0) {
      left[from] -= used;
      payable[to] -= used;
      const step = steps.find((s) => s.from === from && s.to === to);
      if (step) step.paise += used;
      else steps.push({ from, to, paise: used });
    }
  };
  // 1. IGST credit against IGST.
  apply('igst', 'igst');
  // 2. IGST credit against what CGST and SGST credit cannot cover ...
  apply('igst', 'cgst', Math.max(0, payable.cgst - left.cgst));
  apply('igst', 'sgst', Math.max(0, payable.sgst - left.sgst));
  // ... and the rest of it, half to each, before any CGST or SGST credit is used.
  if (left.igst > 0) {
    const rest = left.igst;
    const toSgst = Math.min(payable.sgst, Math.floor(rest / 2));
    const toCgst = Math.min(payable.cgst, rest - toSgst);
    apply('igst', 'cgst', toCgst);
    apply('igst', 'sgst', rest - toCgst);
  }
  // 3. CGST credit against CGST, then IGST; SGST credit against SGST, then IGST.
  apply('cgst', 'cgst');
  apply('cgst', 'igst');
  apply('sgst', 'sgst');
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
async function monthBooks(db: DbOrTx, month: string): Promise<MonthBooks> {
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
    // Pass 13, 2.7: a bill of supply (land, no GST) is outside the tax working.
    .where(and(eq(salesInvoices.status, 'posted'), eq(salesInvoices.documentKind, 'tax_invoice'), between(salesInvoices.invoiceDate, from, to)))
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
        between(raBills.postingDate, from, to),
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
  // Pass 10, 2.2: posted sales credit notes take back output tax, by note date.
  const cn = await db
    .select({
      gstBps: salesCreditNoteLines.gstBps,
      interState: salesCreditNotes.interState,
      taxable: sum(salesCreditNoteLines.taxablePaise),
      cgst: sum(salesCreditNoteLines.cgstPaise),
      sgst: sum(salesCreditNoteLines.sgstPaise),
      igst: sum(salesCreditNoteLines.igstPaise),
    })
    .from(salesCreditNoteLines)
    .innerJoin(salesCreditNotes, eq(salesCreditNotes.id, salesCreditNoteLines.creditNoteId))
    .where(and(eq(salesCreditNotes.status, 'posted'), between(salesCreditNotes.noteDate, from, to)))
    .groupBy(salesCreditNoteLines.gstBps, salesCreditNotes.interState);
  const negate = (l: LineRow): LineRow => ({ ...l, taxable: -l.taxable, cgst: -l.cgst, sgst: -l.sgst, igst: -l.igst });

  const output = side([...out, ...cn.map(negate)]);
  const input = side([...inn, ...ra, ...dn.map(negate)]);

  // Pass 10, 1.4: tax on advances received in the month, and set off against invoices in it.
  const heads = (t: { cgst: SQLWrapper; sgst: SQLWrapper; igst: SQLWrapper }) => ({ cgst: sum(t.cgst), sgst: sum(t.sgst), igst: sum(t.igst) });
  const [received] = await db
    .select(heads({ cgst: gstAdvances.cgstPaise, sgst: gstAdvances.sgstPaise, igst: gstAdvances.igstPaise }))
    .from(gstAdvances)
    .innerJoin(vouchers, eq(vouchers.id, gstAdvances.taxVoucherId))
    .where(and(eq(vouchers.status, 'posted'), between(gstAdvances.receivedOn, from, to)));
  const [adjusted] = await db
    .select(heads({ cgst: gstAdvanceAdjustments.cgstPaise, sgst: gstAdvanceAdjustments.sgstPaise, igst: gstAdvanceAdjustments.igstPaise }))
    .from(gstAdvanceAdjustments)
    .innerJoin(vouchers, eq(vouchers.id, gstAdvanceAdjustments.voucherId))
    .where(and(eq(vouchers.status, 'posted'), between(gstAdvanceAdjustments.date, from, to)));
  const advances = { received: received ?? zero(), adjusted: adjusted ?? zero() };
  const liability = {
    cgst: output.totals.cgst + advances.received.cgst - advances.adjusted.cgst,
    sgst: output.totals.sgst + advances.received.sgst - advances.adjusted.sgst,
    igst: output.totals.igst + advances.received.igst - advances.adjusted.igst,
  };
  return { output, input, debitNotes: side(dn), advances, liability };
}

/** What one month's documents give, before any carried credit. */
interface MonthBooks {
  output: GstSide;
  input: GstSide;
  debitNotes: GstSide;
  advances: { received: HeadAmounts; adjusted: HeadAmounts };
  /** What the month's credit is set against (Pass 10, 1.4): output tax plus advances received less set off. */
  liability: HeadAmounts;
}

const addHeads = (a: HeadAmounts, b: HeadAmounts): HeadAmounts => ({ cgst: a.cgst + b.cgst, sgst: a.sgst + b.sgst, igst: a.igst + b.igst });
const nextMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};

/**
 * Pass 10, 1.3: where the chain of carried credit starts. Setting `gst.itc_opening` gives the month
 * and the portal's credit then; when it is null, the chain starts at zero in the first month with a
 * posted sales invoice, purchase bill (posting date), RA bill or debit note. Null: no GST documents.
 */
export async function creditChainStart(db: DbOrTx): Promise<{ month: string; opening: HeadAmounts } | null> {
  const setting = await getSetting<GstItcOpening | null>(db, 'gst.itc_opening').catch(() => null);
  if (setting) return { month: setting.month, opening: { cgst: setting.cgstPaise, sgst: setting.sgstPaise, igst: setting.igstPaise } };
  const rows = await db.execute<{ first: string | null }>(sql`
    select to_char(min(d), 'YYYY-MM') as first from (
      select min(invoice_date) as d from sales_invoices where status = 'posted'
      union all select min(posting_date) from purchase_bills where status = 'posted'
      union all select min(posting_date) from ra_bills where status = 'posted'
      union all select min(date) from debit_notes where status = 'posted'
    ) x`);
  const first = rows.rows[0]?.first;
  return first ? { month: first, opening: zero() } : null;
}

/**
 * Pass 10, 1.3: the credit carried into `month`, worked out from the books each time (never stored):
 * from the chain's start, each month's input plus the credit carried in is set against its liability
 * (Rule 88A order) and what is left goes to the next month. A month before the start has none.
 */
export async function openingCredit(db: DbOrTx, month: string): Promise<HeadAmounts> {
  const start = await creditChainStart(db);
  if (!start || month < start.month) return zero();
  let credit = start.opening;
  for (let m = start.month; m < month; m = nextMonth(m)) {
    const b = await monthBooks(db, m);
    credit = utilise(b.liability, addHeads(b.input.totals, credit)).carryForward;
  }
  return credit;
}

/**
 * GST for a month: the month's own documents (monthBooks), the credit carried in from the month
 * before, the Rule 88A set-off of both against the month's liability, and the Rule 37 lines.
 */
export async function gstSummary(db: DbOrTx, month: string): Promise<GstSummary> {
  const b = await monthBooks(db, month);
  const opening = await openingCredit(db, month);
  const rule37 = await itc180(db, month);
  return {
    month,
    openingCredit: opening,
    output: b.output,
    input: b.input,
    debitNotes: b.debitNotes,
    advances: b.advances,
    liability: b.liability,
    ...utilise(b.liability, addHeads(b.input.totals, opening)),
    itcLines: itcLines(b.input.totals, rule37),
    rule37,
  };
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
