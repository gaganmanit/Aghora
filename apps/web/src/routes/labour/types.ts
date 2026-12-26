import type { AttendanceStatus, DocStatus, LabourSkill } from '@aghora/shared';
import type { DocCreator, HistoryStep } from '../../workflow';

/** The labour section's own path; section routes are plain strings to the router's types. */
export const LABOUR_PATH: string = '/labour';

export const WAGE_SHEET_LISTS_KEY = ['docs', 'wage_sheet'] as const;
export const wageSheetKey = (id: string) => ['doc', 'wage_sheet', id] as const;

export interface AttendanceCell {
  status: AttendanceStatus;
  otHours: string;
  outsideGeofence: boolean;
  /** Pass 11, 4.2: saved at a fenced site with no position from the phone. */
  locationMissing?: boolean;
  /** The site task the day is booked to. */
  taskId?: string | null;
  /** Held by a wage sheet: no longer editable. */
  locked: boolean;
  /** Pass 12, 3.4: on the first job, the other half was worked on this job: "P (half on B)". */
  halfOn?: { projectId: string; projectCode: string };
  /** Pass 12, 3.4: on the second job, the day is paid on this job: "H (paid on A)". */
  paidOn?: { projectId: string; projectCode: string };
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
  /** Pass 12, 3.4: halves shared with another job's row: "Half here and half on P-1: paid once on P-1". */
  shared?: Array<{ partyId: string; paidOnProjectId: string; paidOnProjectCode: string; message: string }>;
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
  /** From the sheet's payment voucher (Pass 8, 4.1); null while it has none. */
  setOffPaise?: number | null;
  netPaidPaise?: number | null;
  /** The labourer's rate is below the minimum set for their skill (Pass 8, 4.2). */
  belowMinimum?: { skill: LabourSkill; minimumPaise: number } | null;
}

export type WageSheetDetail = WageSheetSummary &
  DocCreator & {
    lines: WageSheetLine[];
    history: HistoryStep[];
    /** The voucher that pays the sheet, once made (Pass 7, 4.5). */
    paymentVoucher?: { id: string; docNo: string | null; status: DocStatus } | null;
    /** Posted with nothing left to pay and no voucher of its own: earlier vouchers paid it. */
    paidEarlier?: boolean;
    /** From before Pass 7 (migration 0055): paid by ordinary vouchers then, so the owner confirms first. */
    legacyPayment?: boolean;
    /** The owner's "earlier payments checked" on such a sheet (re-review N-2). */
    earlierPaymentsConfirmedBy?: string | null;
    earlierPaymentsConfirmedAt?: string | null;
    earlierPaymentsConfirmedByName?: string | null;
  };

/** GET /api/wage-sheets/:id/payable: what Pay would pay (Pass 7 review I-5). */
export interface WageSheetPayable {
  /** From before Pass 7: the owner confirms after checking `earlierPayments`. */
  legacy: boolean;
  /** Who confirmed the earlier payments were checked, and when (null until then). */
  confirmedBy: string | null;
  confirmedAt: string | null;
  payPaise: number;
  setOffPaise: number;
  paidEarlier: boolean;
  /** Of the wage not paid now: `paidPaise` paid by posted vouchers, `waitingPaise` by vouchers still waiting for approval. */
  lines: Array<{ partyId: string; partyName: string; wagePaise: number; paidPaise: number; waitingPaise: number; payPaise: number; advancePaise: number }>;
  earlierPayments: Array<{ voucherId: string; docNo: string | null; date: string; status: DocStatus; partyId: string; partyName: string; amountPaise: number }>;
}

export interface LabourBalance {
  wagesPostedPaise: number;
  paidPaise: number;
  advancesPaise: number;
  balancePaise: number;
}
