import type { DocStatus, Trade, TradeUnit } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

/**
 * Pass 12, Group 1: what the works screens read. Every body here is built on the server from a field
 * list with no rate, amount, cost or bill, for every role (ruling 4).
 */

/** GET /api/jobs: one works booking that is not cancelled. */
export interface JobRow {
  bookingId: string;
  bookingNo: string;
  bookingDate: string;
  clientName: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  siteAddress: string | null;
  trades: Trade[];
  lines: number;
  measuredLines: number;
}

/** GET /api/jobs/:id/scope: one line of the job. */
export interface ScopeLine {
  jobLineId: string;
  lineNo: number;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  agreedQty: string;
  measuredQty: string;
  waitingQty: string;
  lastMeasuredOn: string | null;
  places: string[];
  /** 1.7: the sum of daily report quantities on this line (a guide, never billed). */
  fromReportsQty?: string;
}

export interface JobScope {
  bookingId: string;
  bookingNo: string;
  stage: string;
  clientName: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  siteAddress: string | null;
  lines: ScopeLine[];
  extras: Array<{ extraNo: number; description: string }>;
}

/** GET /api/bookings/:id/job-measurements: one sheet of the job. */
export interface JobSheetRow {
  id: string;
  docNo: string | null;
  measuredOn: string;
  status: DocStatus;
  signed: boolean;
  createdBy: string;
  createdAt: string;
  rowCount: number;
  summary: string | null;
}

/** GET /api/bookings/:id/job-measurements/start-rows: the quoted rows of a line not yet measured. */
export interface StartRow {
  jobLineId: string;
  place: string | null;
  nos: string;
  length: string | null;
  breadth: string | null;
  height: string | null;
  qty: string;
  deduction: boolean;
}

export interface SheetRow {
  rowNo: number;
  jobLineId: string;
  lineNo: number;
  place: string | null;
  nos: string;
  length: string | null;
  breadth: string | null;
  height: string | null;
  qty: string;
  deduction: boolean;
}

export interface SheetLine {
  jobLineId: string;
  lineNo: number;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  agreedQty: string;
  previousQty: string;
  thisQty: string;
  toDateQty: string;
  over: boolean;
}

/** GET /api/job-measurements/:id. */
export interface JobSheet extends DocCreator {
  id: string;
  docNo: string | null;
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  siteAddress: string | null;
  clientName: string;
  measuredOn: string;
  note: string | null;
  status: DocStatus;
  verifiedAt: string | null;
  signedDocumentId: string | null;
  signedDocumentTitle: string | null;
  signedBy: string | null;
  signedAt: string | null;
  createdAt: string;
  updatedAt: string;
  rows: SheetRow[];
  lines: SheetLine[];
  attachments: Attachment[];
  history: HistoryStep[];
  /** 1.5: the firm's name, address and GSTIN for the printed sheet (GET only). */
  company?: { companyName: string; companyAddress: string; companyGstin: string | null };
}

export const jobsKey = ['works', 'jobs'] as const;
export const scopeKey = (id: string) => ['works', 'scope', id] as const;
export const sheetsKey = (bookingId: string) => ['works', 'sheets', bookingId] as const;
export const sheetKey = (id: string) => ['doc', 'job_measurement', id] as const;
