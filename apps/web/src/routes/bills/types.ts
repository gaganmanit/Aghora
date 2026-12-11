import type { DocStatus, TdsSection } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

/**
 * A purchase bill as the API shows it. Money fields are absent in the supervisor's view
 * (the API strips rates, amounts, taxes, totals, TDS and attachments).
 */
export interface BillLineRow {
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
  fy: string;
  projectId: string | null;
  placeOfSupply: string;
  interState: boolean;
  tdsSection: TdsSection | null;
  notes: string | null;
  status: DocStatus;
  docNo: string | null;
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
  journalEntryId?: string | null;
}

/** GET /api/purchase-bills/:id */
export interface BillDetail extends BillSummary, DocCreator {
  lines: BillLineRow[];
  attachments?: Attachment[];
  history: HistoryStep[];
}

/** Query keys: one bill, and every bill list. */
export const billKey = (id: string) => ['doc', 'purchase_bill', id] as const;
export const BILL_LISTS_KEY = ['docs', 'purchase_bill'] as const;

/** "10.000" → "10", "2.500" → "2.5". */
export const formatQty = (qty: string) => (qty.includes('.') ? qty.replace(/\.?0+$/, '') : qty);
