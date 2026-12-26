export type Head = 'cgst' | 'sgst' | 'igst';
export type HeadAmounts = Record<Head, number>;

export interface DaybookEntry {
  id: string;
  entryNo: string;
  date: string;
  narration: string;
  sourceType: string;
  lines: Array<{
    accountCode: string;
    accountName: string;
    partyId: string | null;
    partyName: string | null;
    projectId: string | null;
    projectCode: string | null;
    debitPaise: number;
    creditPaise: number;
  }>;
}
export interface DaybookReport {
  from: string;
  to: string;
  entries: DaybookEntry[];
}

export interface LedgerReport {
  accountId: string;
  accountCode: string;
  accountName: string;
  from: string;
  to: string;
  openingPaise: number;
  rows: Array<{
    date: string;
    entryNo: string;
    narration: string;
    debitPaise: number;
    creditPaise: number;
    balancePaise: number;
  }>;
  closingPaise: number;
}

export interface TrialBalanceReport {
  from: string;
  to: string;
  rows: Array<{
    code: string;
    name: string;
    debitPaise: number;
    creditPaise: number;
  }>;
  totals: { debitPaise: number; creditPaise: number };
}

export interface ProjectCostRow {
  projectId: string;
  projectCode: string;
  projectName: string;
  costs: Array<{ code: string; name: string; paise: number }>;
  totalCostPaise: number;
  revenuePaise: number;
  marginPaise: number;
  marginBps: number | null;
}
export interface ProjectCostReport {
  from: string;
  to: string;
  projects: ProjectCostRow[];
}

export interface GstSide {
  rows: Array<{
    gstBps: number;
    head: Head;
    taxablePaise: number;
    taxPaise: number;
  }>;
  totals: HeadAmounts;
}
export interface InvoiceReversal {
  invoiceId: string;
  docNo: string;
  invoiceDate: string;
  reversalDate: string;
  /** Signed tax movements for the selected month, separate from the posted summary. */
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export interface InputReversal {
  sourceType: 'purchase_bill' | 'ra_bill';
  billId: string;
  docNo: string;
  projectId: string | null;
  projectName: string | null;
  postingDate: string;
  postingEntryId: string;
  reversalDate: string;
  reversalEntryId: string;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export interface GstSummary {
  month: string;
  output: GstSide;
  /** Net of the month's debit notes. */
  input: GstSide;
  /** Input credit given back on the month's debit notes (already taken off `input`). */
  debitNotes?: GstSide;
  utilisation: Array<{ from: Head; to: Head; paise: number }>;
  netPayable: HeadAmounts;
  carryForward: HeadAmounts;
  invoiceReversals?: InvoiceReversal[];
  inputReversals?: InputReversal[];
  /** Pass 8, 1.5: Rule 37 and debit-note credit lines, each "CA to confirm the month". */
  itcLines?: Array<{ key: 'rule37_reverse' | 'rule37_take_back' | 'debit_note_reversal'; label: string; paise: number; note: string; heads?: HeadAmounts }>;
  rule37?: {
    month: string;
    reverse: Array<{ billId: string; billNo: string; partyName: string; billDate: string; day180: string; totalPaise: number; openPaise: number; itcPaise: number; reversePaise: number }>;
    takeBack: Array<{ billId: string; billNo: string; paidSinceLastMonthPaise: number; takeBackPaise: number }>;
  };
}

export const REPORT_TABS = [
  { id: 'daybook', label: 'Day book' },
  { id: 'ledger', label: 'Ledger' },
  { id: 'cashbank', label: 'Cash & bank book' },
  { id: 'trial', label: 'Trial balance' },
  { id: 'project', label: 'Project cost' },
  { id: 'gst', label: 'GST summary' },
  { id: 'retention', label: 'Retention to tag' },
  { id: 'pl', label: 'Profit and loss' },
  { id: 'bs', label: 'Balance sheet' },
  { id: 'tds', label: 'TDS register' },
  { id: 'msme', label: 'Small supplier dues' },
  { id: 'partners', label: "Partners' year-end" },
  { id: 'cashlimits', label: 'Cash above the limits' },
  { id: 'goods-not-billed', label: 'Goods not billed' },
  { id: 'depreciation', label: 'Depreciation' },
  { id: 'balance-confirmations', label: 'Balance confirmations' },
] as const;
export type ReportTab = (typeof REPORT_TABS)[number]['id'];

/** Everything a report needs, kept in the URL so a report can be bookmarked or shared. */
export interface ReportSearch {
  tab?: ReportTab;
  from?: string;
  to?: string;
  month?: string;
  accountId?: string;
  partyId?: string;
  projectId?: string;
  /** Balance sheet date. */
  asOf?: string;
  /** Financial year as "26-27" (TDS register). */
  fy?: string;
  /** Pass 9, 1.4: a quarter of the TDS register ("1" to "4"); blank shows the whole year. */
  quarter?: string;
}

/** One line of a statement: an account group with its accounts, or a single line. */
export interface StatementGroup {
  accountId: string | null;
  code: string;
  name: string;
  amountPaise: number;
  children?: StatementGroup[];
}
export interface ProfitLossReport {
  from: string;
  to: string;
  income: StatementGroup[];
  expenses: StatementGroup[];
  totalIncomePaise: number;
  totalExpensePaise: number;
  profitPaise: number;
}
export interface BalanceSheetReport {
  asOf: string;
  fyStart: string;
  assets: StatementGroup[];
  liabilities: StatementGroup[];
  funds: StatementGroup[];
  profitThisYearPaise: number;
  profitEarlierYearsPaise: number;
  totalAssetsPaise: number;
  totalLiabilitiesAndFundsPaise: number;
}
export interface TdsRegisterReport {
  fy: string;
  /** Pass 11, 1.3: the firm's TAN, or null until it is entered in Settings. */
  tan?: string | null;
  today: string;
  months: Array<{ month: string; section: string; deductedPaise: number; depositedPaise: number; shortPaise: number; dueOn: string; status: 'paid' | 'due' | 'overdue' }>;
  parties: Array<{ partyId: string; name: string; pan: string | null; section: string; deductedPaise: number; note: string | null }>;
}
export interface MsmeDuesReport {
  today: string;
  note: string;
  bills: Array<{
    billId: string;
    billNo: string | null;
    billDate: string;
    partyId: string;
    partyName: string;
    msmeType: 'micro' | 'small' | 'medium';
    udyamNo: string | null;
    creditDays: number | null;
    outstandingPaise: number;
    dueDate: string;
    daysLeft: number;
    status: 'Due' | 'Late';
  }>;
  mediumSuppliers: Array<{ partyId: string; name: string }>;
}
/** Pass 10, 1.9: GET /api/reports/msme-dues?asOf=year-end */
export interface MsmeYearEndReport {
  today: string;
  yearEnd: string;
  note: string;
  bills: Array<MsmeDuesReport['bills'][number] & { label: 'Pay before 31 March' | 'Past its limit' }>;
  totalPaise: number;
}
