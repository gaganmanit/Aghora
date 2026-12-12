import type { ColumnMapping } from '@aghora/shared';

export interface BankAccount {
  id: string;
  code: string;
  name: string;
  active: boolean;
  bookBalancePaise: number;
  statementLines: number;
  unreconciledLines: number;
  lastStatementDate: string | null;
}

export type LineStatus = 'unmatched' | 'matched' | 'voucher_pending' | 'ignored';

export interface StatementLine {
  id: string;
  statementId: string;
  date: string;
  description: string;
  ref: string | null;
  amountPaise: number;
  balancePaise: number | null;
  status: LineStatus;
  matchMethod: 'auto' | 'manual' | null;
  matchedAt: string | null;
  journalLineId: string | null;
  entryNo: string | null;
  entryDate: string | null;
  entryNarration: string | null;
  voucherId: string | null;
  voucherStatus: string | null;
  ignoreReason: string | null;
}

export interface BookLine {
  journalLineId: string;
  entryId: string;
  entryNo: string;
  date: string;
  narration: string;
  sourceType: string;
  sourceId: string | null;
  amountPaise: number;
  counterparty: string | null;
  statementLineId: string | null;
}

export interface Statement {
  id: string;
  fileName: string | null;
  fromDate: string;
  toDate: string;
  lineCount: number;
  duplicateCount: number;
  closingBalancePaise: number | null;
  mapping: ColumnMapping;
  importedAt: string;
  importedByName: string;
}

export interface Preview {
  preset: string | null;
  mapping: ColumnMapping | null;
  headers: string[];
  lines: Array<{ rowNo: number; date: string; description: string; ref: string | null; amountPaise: number; balancePaise: number | null }>;
  lineCount: number;
  errors: Array<{ rowNo: number; message: string }>;
  ignored: number;
  sample: string[][];
}

export interface Brs {
  account: { id: string; name: string };
  asOf: string;
  bookBalancePaise: number;
  unpresentedPayments: { totalPaise: number; items: BookLine[] };
  uncreditedReceipts: { totalPaise: number; items: BookLine[] };
  bankDebitsNotInBooks: { totalPaise: number; items: StatementLine[] };
  bankCreditsNotInBooks: { totalPaise: number; items: StatementLine[] };
  computedBankBalancePaise: number;
  statementBalancePaise: number | null;
  statementBalanceDate: string | null;
  differencePaise: number | null;
  ignoredCount: number;
}

export const BANK_KEY = ['bank'] as const;

export const LINE_STATUS: Record<LineStatus, { label: string; tone: 'slate' | 'green' | 'amber' | 'violet' }> = {
  unmatched: { label: 'Unmatched', tone: 'amber' },
  matched: { label: 'Matched', tone: 'green' },
  voucher_pending: { label: 'Voucher pending', tone: 'violet' },
  ignored: { label: 'Set aside', tone: 'slate' },
};
