import type { AttendanceStatus, DocStatus } from '@aghora/shared';
import type { DocCreator, HistoryStep } from '../../workflow';

/** The labour section's own path; section routes are plain strings to the router's types. */
export const LABOUR_PATH: string = '/labour';

export const WAGE_SHEET_LISTS_KEY = ['docs', 'wage_sheet'] as const;
export const wageSheetKey = (id: string) => ['doc', 'wage_sheet', id] as const;

export interface AttendanceCell {
  status: AttendanceStatus;
  otHours: string;
  outsideGeofence: boolean;
  /** The site task the day is booked to. */
  taskId?: string | null;
  /** Held by a wage sheet: no longer editable. */
  locked: boolean;
}

/** GET /api/projects/:id/attendance. A supervisor's copy has no rates or sheet ids. */
export interface AttendanceGrid {
  projectId: string;
  from: string;
  to: string;
  labourers: Array<{ partyId: string; name: string; days: Record<string, AttendanceCell> }>;
}

/** Response of PUT /api/projects/:id/attendance/:date. */
export interface MarkResult {
  entries: Array<{ partyId: string; status: AttendanceStatus; otHours: string }>;
  /** Labourers marked outside the project's geofence. */
  outsideGeofence: string[];
  distanceM: number | null;
}

export interface WageSheetSummary {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  fromDate: string;
  toDate: string;
  hoursPerDay: string;
  otMultiplier: string;
  totalPaise: number;
  status: DocStatus;
  docNo: string | null;
  createdBy: string;
}

export interface WageSheetLine {
  lineNo: number;
  partyId: string;
  partyName: string;
  presentDays: number;
  halfDays: number;
  days: string;
  otHours: string;
  dailyRatePaise: number;
  otPaise: number;
  amountPaise: number;
}

export type WageSheetDetail = WageSheetSummary &
  DocCreator & {
    lines: WageSheetLine[];
    history: HistoryStep[];
    /** The voucher that pays the sheet, once made (Pass 7, 4.5). */
    paymentVoucher?: { id: string; docNo: string | null; status: DocStatus } | null;
  };

export interface LabourBalance {
  wagesPostedPaise: number;
  paidPaise: number;
  advancesPaise: number;
  balancePaise: number;
}
