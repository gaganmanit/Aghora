import type { GstReconStatus } from '@aghora/shared';

export interface ReconSummary {
  period: string;
  import: { id: string; fileName: string | null; importedAt: string; invoiceCount: number; creditNoteCount?: number; skipped: Array<{ section: string; count: number }>; gstin: string | null } | null;
  counts: Record<GstReconStatus, number>;
  total: number;
  matchRateBps: number | null;
  itcAtRiskPaise: number;
  unclaimedItcPaise: number;
  openIssues: number;
  flagged: number;
  staleCount?: number;
}

export interface ReconItem {
  id: string;
  stale?: boolean;
  staleReason?: 'source_changed' | 'reported_later' | null;
  revision?: string;
  status: GstReconStatus;
  recordId: string | null;
  billId: string | null;
  /** The contractor's RA bill when the books side is one. */
  raBillId?: string | null;
  /** Pass 8, 1.3: our debit note when the row is a supplier credit note. */
  debitNoteId?: string | null;
  docType?: 'invoice' | 'credit_note';
  partyId: string | null;
  partyName: string | null;
  supplierName: string | null;
  ctin: string | null;
  invoiceNo: string;
  portalDate: string | null;
  booksDate: string | null;
  portalTaxablePaise: number | null;
  booksTaxablePaise: number | null;
  portalTaxPaise: number | null;
  booksTaxPaise: number | null;
  itcAtRiskPaise: number;
  detail: string | null;
  resolution: 'open' | 'accepted' | 'flagged';
  note: string | null;
  resolvedAt: string | null;
}

export interface GstHold {
  partyId: string;
  partyName: string;
  flaggedPaise: number;
  openPaise: number;
  invoices: number;
}

interface TaxSplit {
  cgst: number;
  sgst: number;
  igst: number;
}

export interface GstMonth {
  period: string;
  outputTaxPaise: number;
  inputTaxPaise: number;
  netPayablePaise: number;
  carryForwardPaise: number;
  /** Pass 10, 1.3: credit carried in from the month before, all heads. */
  openingCreditPaise?: number;
  /** Pass 10, 1.3: the portal's closing credit as typed, and portal less books by head. */
  portalCredit?: (TaxSplit & { enteredAt: string }) | null;
  portalDifference?: TaxSplit | null;
  /** Pass 10, 1.4: invoices + advances received − advances set off = liability; less credit used = cash. */
  payable?: { invoicesPaise: number; advancesReceivedPaise: number; advancesAdjustedPaise: number; liabilityPaise: number; creditUsedPaise: number; cashPaise: number };
  /** Pass 10, 1.4: client receipts of the month not yet marked as an advance or not. */
  unmarkedReceipts?: Array<{ voucherId: string; docNo: string | null; date: string; partyId: string; partyName: string; amountPaise: number }>;
  books: { output: { totals: TaxSplit }; input: { totals: TaxSplit }; netPayable: TaxSplit; carryForward: TaxSplit; openingCredit?: TaxSplit; utilisation?: Array<{ from: string; to: string; paise: number }> };
  /** Pass 10, 1.5: GSTR-3B marked filed in Due dates, and the month's set-off and payment if made. */
  gstr3bFiled?: boolean;
  setOff?: {
    journalVoucherId: string;
    journalStatus: string;
    journalNo: string | null;
    /** Review I-1: the day the journal posts on (the first open day when the month is locked). */
    journalDate?: string;
    /** Review N-2: the day the journal must be dated now: the month's last day, or the first open day while the month is locked. */
    postingDate?: string;
    monthLocked?: boolean;
    paymentVoucherId: string | null;
    paymentStatus: string | null;
    paymentNo: string | null;
    cpin: string | null;
    cin: string | null;
    challanDate: string | null;
  } | null;
  advances: { taxOnAdvancesPaise: number; setOffPaise: number; openBalancePaise: number };
  reconciliation: ReconSummary;
  heldFromSuppliersPaise: number;
  holds: GstHold[];
}

export interface RateRow {
  gstBps: number;
  taxablePaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
}

export interface Gstr1 {
  period: string;
  b2b: Array<{ invoiceId: string; invoiceNo: string; date: string; recipientName: string | null; gstin: string; placeOfSupply: string; reverseCharge: 'N'; valuePaise: number; rates: RateRow[] }>;
  b2cl: Array<{ invoiceId: string; invoiceNo: string; date: string; placeOfSupply: string; valuePaise: number; rates: RateRow[] }>;
  b2cs: Array<{ placeOfSupply: string; type: 'intra' | 'inter' } & RateRow>;
  hsn: Array<{ sac: string; count: number } & RateRow>;
  /** Pass 10, 1.6: table 12 by buyer: with a GSTIN, and all others. */
  hsnB2b?: Array<{ sac: string; count: number } & RateRow>;
  hsnB2c?: Array<{ sac: string; count: number } & RateRow>;
  documents: Array<{ nature: string; from: string; to: string; total: number; cancelled: number }>;
  advancesReceived: Array<{ placeOfSupply: string } & RateRow>;
  advancesAdjusted: Array<{ placeOfSupply: string } & RateRow>;
  /** Review I-5: table 9B, posted credit notes of the month. `table` is where each goes on the portal. */
  creditNotes?: Gstr1CreditNote[];
  /** Pass 13, 2.7: table 8, nil rated, exempted and non-GST supplies (bills of supply for land). */
  exemptNonGst?: { rows: Array<{ supply: 'inter_registered' | 'intra_registered' | 'inter_unregistered' | 'intra_unregistered'; nilPaise: number; exemptPaise: number; nonGstPaise: number }>; billsOfSupply: number };
  totals: { b2b: Omit<RateRow, 'gstBps'>; b2cl: Omit<RateRow, 'gstBps'>; b2cs: Omit<RateRow, 'gstBps'>; all: Omit<RateRow, 'gstBps'>; creditNotes?: Omit<RateRow, 'gstBps'>; invoiceCount: number; exemptNonGst?: number };
}

export interface Gstr1CreditNote {
  noteId: string;
  noteNo: string;
  date: string;
  invoiceId: string;
  invoiceNo: string | null;
  invoiceDate: string;
  recipientName: string | null;
  gstin: string | null;
  placeOfSupply: string;
  valuePaise: number;
  registered: boolean;
  table: 'cdnr' | 'cdnur' | 'b2cs';
  noteType: 'C';
  rates: RateRow[];
}

export interface Advance {
  id: string;
  receiptVoucherId: string;
  receiptNo: string | null;
  partyId: string;
  partyName: string;
  projectId: string | null;
  projectCode: string | null;
  receivedOn: string;
  amountPaise: number;
  gstBps: number;
  placeOfSupply: string;
  interState: boolean;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  taxVoucherId: string;
  taxVoucherStatus: string;
  taxVoucherNo: string | null;
  note: string | null;
  adjustedTaxablePaise: number;
  balanceTaxablePaise: number;
  adjustments: Array<{ id: string; salesInvoiceId: string; invoiceNo: string | null; date: string; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; voucherId: string; voucherStatus: string; voucherNo: string | null }>;
}

export interface AdvanceCandidate {
  voucherId: string;
  docNo: string | null;
  date: string;
  narration: string;
  projectId: string | null;
  partyId: string;
  partyName: string;
  amountPaise: number;
}

/** Tax of a rate row (all heads). */
export const taxOf = (r: Pick<RateRow, 'igstPaise' | 'cgstPaise' | 'sgstPaise'>) => r.igstPaise + r.cgstPaise + r.sgstPaise;

export const GST_KEY = ['gst'] as const;

/** GST state codes (first two digits of a GSTIN; place of supply). */
export const GST_STATE: Record<string, string> = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha',
  '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra',
  '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other territory',
};
export const stateName = (code: string) => (GST_STATE[code] ? `${code} ${GST_STATE[code]}` : code);
