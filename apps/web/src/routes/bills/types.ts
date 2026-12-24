import type { DocStatus, MatchStatus, PayStatus, TdsSection } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

/**
 * A purchase bill as the API shows it. Money fields are absent in the supervisor's view
 * (the API strips rates, amounts, taxes, totals, TDS and attachments).
 */
export interface BillLineRow {
  /** Bill line id (a debit note names the line it takes from). */
  id?: string;
  lineNo: number;
  description: string;
  hsnSac: string | null;
  accountId: string;
  projectId: string | null;
  /** Decimal string, e.g. "10.000". */
  qty: string;
  unit: string;
  gstBps: number;
  itcEligible: boolean;
  /** The purchase order line this bill line is for (3-way match). */
  poLineId?: string | null;
  ratePaise?: number;
  taxablePaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
}

export interface BillSummary {
  id: string;
  partyId: string;
  partyName: string;
  billNo: string;
  billDate: string;
  /** Pass 10, 1.1: the day the books take the bill (the bill date unless its month was locked). */
  postingDate?: string;
  fy: string;
  projectId: string | null;
  placeOfSupply: string;
  interState: boolean;
  tdsSection: TdsSection | null;
  notes: string | null;
  status: DocStatus;
  docNo: string | null;
  /** The purchase order the bill is against, if any. */
  purchaseOrderId?: string | null;
  poNo?: string | null;
  /** Why cost lines were billed without the order while the vendor had unbilled deliveries. */
  openGrnNote?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  tdsBps?: number;
  taxablePaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
  roundOffPaise?: number;
  totalPaise?: number;
  tdsPaise?: number;
  payablePaise?: number;
  /** Pass 8, 1.2: a posted bill's pay status (office list only). */
  payStatus?: { status: PayStatus; openPaise: number } | null;
  journalEntryId?: string | null;
}

/** One line of the 3-way match: ordered, received at site and billed, PO rate against bill rate. */
export interface MatchLine {
  lineNo: number;
  poLineId: string;
  description: string;
  unit: string;
  orderedQty: string;
  receivedQty: string;
  billQty: string;
  billedTotalQty: string;
  poRatePaise: number;
  billRatePaise: number;
  poGstBps: number;
  billGstBps: number;
  status: MatchStatus;
  qtyOk: boolean;
  rateOk: boolean;
}

export interface BillMatch {
  purchaseOrderId: string;
  poNo: string | null;
  tolerancePct: number;
  status: MatchStatus;
  lines: MatchLine[];
  unlinkedLines: number;
}

/** GET /api/purchase-bills/:id */
export interface BillDetail extends BillSummary, DocCreator {
  lines: BillLineRow[];
  /** Office view of a bill against a purchase order. */
  match?: BillMatch | null;
  attachments?: Attachment[];
  history: HistoryStep[];
  /** Debit notes against the bill that are not cancelled (office view). */
  debitNotes?: Array<{ id: string; docNo: string | null; date: string; status: DocStatus; reason: string; totalPaise: number }>;
  /** Total of the approved ones. */
  debitNotesPaise?: number;
}

/** Query keys: one bill, and every bill list. */
export const billKey = (id: string) => ['doc', 'purchase_bill', id] as const;
export const BILL_LISTS_KEY = ['docs', 'purchase_bill'] as const;

/** "10.000" → "10", "2.500" → "2.5". */
export const formatQty = (qty: string) => (qty.includes('.') ? qty.replace(/\.?0+$/, '') : qty);
