import type { CashWarning, DocStatus, VoucherType } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

export interface VoucherLineRow {
  accountId: string;
  partyId: string | null;
  projectId: string | null;
  debitPaise: number;
  creditPaise: number;
  narration: string | null;
}

/** A voucher as GET /api/vouchers lists it. */
export interface VoucherSummary {
  id: string;
  type: VoucherType;
  date: string;
  narration: string;
  projectId: string | null;
  /** Cheque or UTR number (payment, receipt and contra). */
  instrumentRef?: string | null;
  status: DocStatus;
  docNo: string | null;
  journalEntryId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  amountPaise: number;
}

/** GET /api/vouchers/:id */
export interface VoucherDetail extends VoucherSummary, DocCreator {
  lines: VoucherLineRow[];
  attachments: Attachment[];
  history: HistoryStep[];
  /** Pass 9, 1.2: cash over the limits for a party on this voucher's date. */
  cashWarnings?: CashWarning[];
}

export const VOUCHER_LABEL: Record<VoucherType, string> = {
  payment: 'Payment',
  receipt: 'Receipt',
  contra: 'Contra',
  journal: 'Journal',
};

/** Query keys: one voucher, and every voucher list. */
export const voucherKey = (id: string) => ['doc', 'voucher', id] as const;
export const VOUCHER_LISTS_KEY = ['docs', 'voucher'] as const;
