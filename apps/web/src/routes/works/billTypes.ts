import type { BillingMode, DocStatus, Trade, TradeUnit, WorksTrigger } from '@aghora/shared';
import type { BookingDetail, BookingStageRow } from '../sales/types';

/** Pass 12, Group 2: what the booking page reads for a works booking billed by stages or by measurement. */

/** Pass 12, 2.1: when the site recorded a stage as done, and by which record. */
export type SiteDoneSource = 'milestone' | 'inspection' | 'booking' | 'attendance' | 'measurement' | 'report';

export type WorksStageRow = Omit<BookingStageRow, 'siteDone'> & {
  siteDone?: { source: SiteDoneSource; date: string } | null;
  /** The record that finishes this stage on a works booking; null: matched by name. */
  worksTrigger?: WorksTrigger | null;
};

export interface Billing {
  mode: BillingMode;
  canChange: boolean;
  /** What holds the mode where it is, in plain words. */
  lockedBy: string | null;
  /** The whole sentence the screen shows for it (review C-1, M-2). */
  lockedMessage?: string | null;
  /** Re-review N-1: the final account by trade is signed, so no stage or extra by quantity is demanded. */
  finalAccountSigned?: boolean;
}

/** Pass 12, 2.2: a running or final bill on the booking, with its invoice. */
export interface WorksBillRow {
  id: string;
  billNo: number;
  kind: 'running' | 'final';
  billDate: string;
  grossPaise: number;
  advanceRecoveredPaise: number;
  taxablePaise: number;
  unsignedReason: string | null;
  salesInvoiceId: string;
  invoiceNo: string | null;
  invoiceStatus: DocStatus;
  invoiceTotalPaise: number;
}

export type WorksBookingDetail = Omit<BookingDetail, 'stages'> & {
  stages: WorksStageRow[];
  billing?: Billing | null;
  worksBills?: WorksBillRow[];
};

/** Pass 12, 2.2: a line of the running bill preview. */
export interface RunningBillLine {
  jobLineId: string;
  lineNo: number;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  sac: string;
  listGstBps: number | null;
  ratePaise: number;
  agreedQty: string;
  measuredQty: string;
  billedQty: string;
  availableQty: string;
  overQty: string;
  thisQty: string;
  lastMeasuredOn: string | null;
  amountPaise: number;
  recoveredPaise: number;
  taxablePaise: number;
}

/** Pass 12, 2.2: what a running bill dated `billDate` would take. */
export interface RunningBillPlan {
  bookingId: string;
  bookingNo: string;
  clientName: string;
  billingMode: BillingMode | null;
  billDate: string;
  billNo: number;
  gstBps: number;
  lines: RunningBillLine[];
  advance: { billedPaise: number; recoveredBeforePaise: number; thisBillPaise: number };
  grossPaise: number;
  recoveredPaise: number;
  taxablePaise: number;
  gstPaise: number;
  totalPaise: number;
  sheets: Array<{ id: string; docNo: string | null; measuredOn: string; signed: boolean }>;
  warnings: string[];
  gstNote: string;
}

/** Pass 12, 2.4: one line of the final account by trade. */
export interface WorksFinalLine {
  jobLineId: string;
  lineNo: number;
  source: 'quoted' | 'extra';
  trade: Trade;
  description: string;
  unit: TradeUnit;
  ratePaise: number;
  agreedQty: string;
  measuredQty: string;
  finalQty: string;
  note: string | null;
  billedQty: string;
  amountPaise: number;
}

/** Pass 12, 2.4: every figure of the final account by trade, as shown and as signed. */
export interface WorksFinalFigures {
  lines: WorksFinalLine[];
  linesValuePaise: number;
  extrasPaise: number;
  creditsPaise: number;
  beforeGstPaise: number;
  gstBps: number;
  gstPaise: number;
  /** Review I-3: what the invoices' rounding to the rupee adds (or takes off). */
  roundOffPaise?: number;
  totalPaise: number;
  billedTaxablePaise: number;
  billedPaise: number;
  toBillPaise: number;
  receivedPaise: number;
  receivedBeforeErpPaise: number;
  beforeErpOpeningNo: string | null;
  tdsPaise: number;
  balancePaise: number;
  agreedValuePaise: number;
  gstNote: string;
}

export interface WorksFinalCreditNote {
  id: string;
  docNo: string | null;
  status: DocStatus;
  noteDate: string;
  taxablePaise: number;
  totalPaise: number;
  invoiceId: string;
  invoiceNo: string | null;
}

/** GET /api/bookings/:id/works-final-account. */
export interface WorksFinalAccountData {
  booking: { id: string; bookingNo: string; stage: string; billingMode: BillingMode | null; clientName: string; projectCode: string; projectName: string; siteAddress: string | null };
  id: string | null;
  status: 'draft' | 'signed';
  saved: boolean;
  note: string | null;
  signedOn: string | null;
  signedDocumentId: string | null;
  updatedAt: string | null;
  lines: WorksFinalLine[];
  current: WorksFinalFigures;
  snapshot: WorksFinalFigures | null;
  finalBill: (WorksBillRow & { lines: unknown[] }) | null;
  creditNotes: WorksFinalCreditNote[];
  /** Review I-2: the demands signing raised for agreed lump-sum extras. */
  extraDemands?: WorksFinalExtraDemand[];
  /** Review I-2: agreed lump-sum extras not yet demanded; signing demands each. */
  extrasToDemand?: Array<{ id: string; extraNo: number; description: string; amountPaise: number }>;
  /** Pass 13 T-1: old invoices of the client in the opening that could be for this job, and the owner's check of each. */
  oldInvoices?: WorksOldInvoice[];
  settled: boolean;
}

/** Pass 13 T-1: an old invoice of the client in the opening's dues, on this job's site, from before the job was booked. */
export interface WorksOldInvoice {
  openingRowId: string;
  docNo: string | null;
  docDate: string | null;
  amountPaise: number;
  /** The opening is approved, so the row can no longer be corrected there. */
  openingPosted: boolean;
  checked: { reason: string; byName: string; at: string } | null;
}

export interface WorksFinalExtraDemand {
  extraId: string;
  extraNo: number;
  description: string;
  invoiceId: string;
  invoiceNo: string | null;
  invoiceStatus: DocStatus;
  taxablePaise: number;
  totalPaise: number;
}
