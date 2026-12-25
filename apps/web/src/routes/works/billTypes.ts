import type { BillingMode, DocStatus, WorksTrigger } from '@aghora/shared';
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
