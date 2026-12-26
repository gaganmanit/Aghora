import type { BudgetHead } from '@aghora/shared';
import type { GstMonth } from '../gst/types';

export interface BudgetRow {
  projectId: string;
  projectCode: string;
  projectName: string;
  status: string;
  heads: Array<{ head: BudgetHead; budgetPaise: number; actualPaise: number; committedPaise?: number }>;
  /** Pass 12, 4.6: after Fill from quotation on a works job, its lines with no cost rate. */
  notInBudget?: Array<{ lineNo: number; description: string }>;
  budgetPaise: number;
  actualPaise: number;
  revenuePaise: number;
  /** Open purchase orders not yet delivered, before GST (Pass 7; absent from older servers). */
  committedMaterialPaise?: number;
  /** Issued work orders not yet billed. */
  committedSubcontractPaise?: number;
  /** Actual plus committed. */
  projectedCostPaise?: number;
  /** Agreement value of the live bookings; null when there is none. */
  contractValuePaise?: number | null;
  expectedMarginPaise?: number | null;
  /** Pass 8, 4.7: agreed client extras, already inside the contract value. */
  extrasAgreedPaise?: number;
  /** Posted booking receipts less refunds to the client. */
  clientReceivedPaise?: number;
  /** Cash and bank paid out on entries tagged to the project (transfers left out). */
  paidOutPaise?: number;
  /** Received less paid out: negative means the company is funding the site. */
  cashPositionPaise?: number;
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
