import type { BudgetHead } from '@aghora/shared';
import type { GstMonth } from '../gst/types';

export interface BudgetRow {
  projectId: string;
  projectCode: string;
  projectName: string;
  status: string;
  heads: Array<{ head: BudgetHead; budgetPaise: number; actualPaise: number }>;
  budgetPaise: number;
  actualPaise: number;
  revenuePaise: number;
  hasBudget: boolean;
  budgetUpdatedAt: string | null;
}

interface CashPeriod {
  receiptsPaise: number;
  paymentsPaise: number;
  // Older servers expose combined amounts only.
  postedReceiptsPaise?: number;
  postedPaymentsPaise?: number;
  estimatedReceiptsPaise?: number;
  estimatedPaymentsPaise?: number;
}

export interface Flow {
  basis?: 'posted' | 'estimate';
  kind: 'receipt' | 'payment';
  source: string;
  ref: string;
  party: string;
  due: string;
  paise: number;
  link: string | null;
}

export interface Analytics {
  from: string;
  to: string;
  projectId: string | null;
  today: string;
  cashflow: { months: Array<{ month: string; inflowPaise: number; outflowPaise: number; netPaise: number }>; inflowPaise: number; outflowPaise: number };
  forecast: {
    asOf?: string;
    scope?: { kind: 'company' | 'project'; projectId: string | null };
    openingPaise: number;
    weeks: Array<CashPeriod & { weekStart: string; closingPaise: number }>;
    later: CashPeriod;
    overdueReceivablesPaise: number;
    overduePayablesPaise: number;
    lowestClosingPaise: number;
    upcoming: Flow[];
  };
  budgets: BudgetRow[];
  approvals: { count: number; valuePaise: number; byType: Array<{ docType: string; label: string; count: number; valuePaise: number; oldestDays: number }> };
  governance: { escalations: { open: number; byLevel: [number, number, number] }; documents: { expiringSoon: number; expired: number }; bank: { unreconciledLines: number; unreconciledPaise: number } };
  gst: GstMonth;
}
