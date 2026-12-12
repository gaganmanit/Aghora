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

export interface Flow {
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
    openingPaise: number;
    weeks: Array<{ weekStart: string; receiptsPaise: number; paymentsPaise: number; closingPaise: number }>;
    later: { receiptsPaise: number; paymentsPaise: number };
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
