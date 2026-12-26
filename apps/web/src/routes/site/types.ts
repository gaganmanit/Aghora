import type { AlignmentFlag, AssetCategory, AssetCondition, CustodianType, DocStatus, HindranceCategory, RecoverySource, WastageReason, Weather, WriteoffReason } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

// Site screens of two modules share this folder: daily progress reports and tasks (DPR, first
// half) and site stock control and assets (second half).

export const DPR_PATH: string = '/dpr';
export const TASKS_PATH: string = '/labour/tasks';

export const DPR_LISTS_KEY = ['docs', 'dpr'] as const;
export const dprKey = (id: string) => ['doc', 'dpr', id] as const;
export const DPR_SUMMARY_KEY = ['dpr', 'summary'] as const;
export const dprContextKey = (projectId: string, date: string) => ['dpr-context', projectId, date] as const;
export const tasksKey = (projectId: string) => ['tasks', projectId] as const;

export interface DprSummaryRow extends DocCreator {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  reportDate: string;
  weather: Weather;
  status: DocStatus;
  createdAt: string;
  headcount: number;
  workCount: number;
  activities: string | null;
  openHindrances: number;
  flaggedAlignments: number;
  photoCount: number;
}

export interface DprManpowerRow {
  source: 'direct' | 'contractor';
  contractorId: string | null;
  contractorName: string | null;
  trade: string;
  headcount: number;
  note: string | null;
  /** Direct labour read live from attendance (a draft). */
  live: boolean;
}

export interface DprWorkRow {
  lineNo: number;
  activity: string;
  location: string | null;
  qty: string | null;
  uom: string | null;
  pctComplete: number | null;
  woItemId: string | null;
  woItemDescription: string | null;
  woNo: string | null;
  contractorId: string | null;
  contractorName: string | null;
  normId: string | null;
  normName: string | null;
}

export interface DprMaterialRow {
  lineNo: number;
  itemId: string;
  itemName: string;
  uom: string;
  qty: string;
  contractorId: string | null;
  contractorName: string | null;
  /** Pass 8, 3.1: the contractor's work order the material was for. */
  workOrderId?: string | null;
  workOrderNo?: string | null;
  note: string | null;
}

export interface DprHindrance {
  id: string;
  lineNo: number;
  category: HindranceCategory;
  description: string;
  hoursLost: string | null;
  status: 'open' | 'resolved';
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface DprAlignment {
  contractorId: string | null;
  contractorName: string | null;
  itemId: string;
  itemName: string;
  uom: string;
  normNames: string;
  workQty: string;
  expectedQty: string;
  actualQty: string;
  varianceBps: number | null;
  toleranceBps: number;
  flag: AlignmentFlag;
  live: boolean;
}

export interface Receipt {
  grnId: string;
  grnNo: string | null;
  vendorName: string;
  itemId: string;
  itemName: string;
  uom: string;
  acceptedQty: string;
  rejectedQty: string;
}

export interface Issue {
  itemId: string;
  itemName: string;
  uom: string;
  /** Review I-5: what stayed with the work, net of the same day's returns. */
  qty: string;
  issuedQty?: string;
  returnedQty?: string;
}

export interface DprDetail extends DocCreator {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  reportDate: string;
  weather: Weather;
  weatherNote: string | null;
  machinery: string | null;
  notes: string | null;
  status: DocStatus;
  submittedAt: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  manpower: DprManpowerRow[];
  totalHeadcount: number;
  work: DprWorkRow[];
  materials: DprMaterialRow[];
  hindrances: DprHindrance[];
  alignment: DprAlignment[];
  received: Receipt[];
  issued: Issue[];
  attachments: Attachment[];
  history: HistoryStep[];
}

export interface OpenHindrance {
  id: string;
  dprId: string;
  reportDate: string;
  category: HindranceCategory;
  description: string;
  hoursLost: string | null;
}

/** GET /api/projects/:id/dpr-context/:date. */
export interface DprContext {
  projectId: string;
  date: string;
  existing: { id: string; status: DocStatus } | null;
  direct: Array<{ trade: string; headcount: number }>;
  received: Receipt[];
  issued: Issue[];
  /** The day's issues by who was given the material (null: direct work). */
  /** Review I-5: net of the same day's returns; `issuedQty` and `returnedQty` are given when something came back. */
  issuedByContractor?: Array<{ itemId: string; contractorId: string | null; workOrderId?: string | null; workOrderNo?: string | null; qty: string; issuedQty?: string; returnedQty?: string }>;
  /** The latest submitted report before this day, for "Start from the last report". */
  previous?: {
    date: string;
    crews: Array<{ contractorId: string; trade: string; headcount: number }>;
    machinery: string | null;
    workLines: Array<{ woItemId: string | null; description: string }>;
  } | null;
  openHindrances: OpenHindrance[];
  woItems: Array<{
    id: string;
    description: string;
    uom: string;
    normId: string | null;
    workOrderId: string;
    woNo: string | null;
    woTitle: string;
    contractorId: string;
    contractorName: string;
  }>;
}

/** GET /api/dpr/summary. */
export interface DprKpis {
  asOf: string;
  since: string;
  activeProjects: number;
  submittedToday: number;
  missingToday: number;
  awaitingReview: number;
  openBlockers: number;
  hoursLostOpen: number;
  variances7Days: number;
  projects: Array<{
    projectId: string;
    code: string;
    name: string;
    today: { id: string; status: DocStatus; docNo: string | null } | null;
    submittedToday: boolean;
    lastReportDate: string | null;
    reportsLast7Days: number;
    openBlockers: number;
    variances7Days: number;
  }>;
  blockers: Array<OpenHindrance & { projectId: string; projectCode: string }>;
  variances: Array<{
    dprId: string;
    projectId: string;
    projectCode: string;
    reportDate: string;
    contractorId: string | null;
    contractorName: string | null;
    itemName: string;
    uom: string;
    normNames: string | null;
    expectedQty: string;
    actualQty: string;
    varianceBps: number | null;
    flag: AlignmentFlag;
  }>;
}

export interface ProjectTask {
  id: string;
  projectId: string;
  code: string | null;
  name: string;
  active: boolean;
  createdAt: string;
  labourDays: string;
  lastWorked: string | null;
}

export interface TaskCosts {
  projectId: string;
  from: string;
  to: string;
  tasks: Array<{
    taskId: string | null;
    taskName: string;
    labourers: number;
    days: string;
    otHours: string;
    costPaise: number;
  }>;
  totalPaise: number;
}

export interface AttendanceDayRecord {
  id: string;
  projectId: string;
  date: string;
  lat: number | null;
  lng: number | null;
  note: string | null;
  open: boolean;
  attachments: Attachment[];
}

// --- site stock control and assets ----------------------------------------------------------

export const STOCK_CONTROL_PATH: string = '/stock-control';
export const ASSETS_PATH: string = '/assets';

/** Query keys: ['docs', type] lists and ['doc', type, id] details, as the workflow buttons refresh them. */
export const listKey = (type: string, filters: object = {}) => ['docs', type, filters] as const;
export const docKey = (type: string, id: string) => ['doc', type, id] as const;

// --- wastage ---------------------------------------------------------------------------------------

export interface Recovery {
  id: string;
  amountPaise?: number;
  status: 'open' | 'recovered' | 'waived';
  raBillRef: string | null;
  recoveredOn: string | null;
  waiveReason: string | null;
}

export interface WastageRow {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  wastageDate: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  qty: string;
  reason: WastageReason;
  note: string;
  contractorId: string | null;
  contractorName: string | null;
  /** Office roles only; an estimate at today's average cost until approved. */
  valuePaise?: number;
  unitCostPaise?: number | null;
  valueIsEstimate: boolean;
  status: DocStatus;
  journalEntryId: string | null;
  createdBy: string;
  createdAt: string;
  photoCount?: number;
}

export interface WastageDetail extends WastageRow, DocCreator {
  updatedAt?: string;
  onHandQty: string;
  recovery: Recovery | null;
  attachments: Attachment[];
  history: HistoryStep[];
}

// --- stock audits ------------------------------------------------------------------------------------

export interface AuditRow {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  auditDate: string;
  status: DocStatus;
  flaggedCount: number;
  shortagePaise?: number;
  excessPaise?: number;
  lineCount: number;
  countedCount: number;
  createdBy: string;
  createdAt: string;
}

export interface AuditLine {
  itemId: string;
  itemCode: string;
  itemName: string;
  category: string;
  uom: string;
  bookQty: string;
  /** Submitted audits only: the book now, when stock dated on or before the count was entered after submission. */
  bookNowQty?: string | null;
  countedQty: string | null;
  remark: string | null;
  flagged: boolean;
  varianceQty: string | null;
  variancePct: number | null;
  unitCostPaise?: number;
  varianceValuePaise?: number;
}

export interface AuditDetail extends DocCreator {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  auditDate: string;
  note: string | null;
  tolerancePct: number;
  flaggedCount: number;
  /** Lines whose book moved after submission (submitted audits). */
  bookChangedCount?: number;
  shortagePaise?: number;
  excessPaise?: number;
  status: DocStatus;
  journalEntryId: string | null;
  lines: AuditLine[];
  counted: number;
  attachments: Attachment[];
  history: HistoryStep[];
  createdAt: string;
}

// --- transfers ---------------------------------------------------------------------------------------

export interface TransferRow {
  id: string;
  docNo: string | null;
  fromProjectId: string;
  fromProjectCode: string;
  fromProjectName: string;
  toProjectId: string;
  toProjectCode: string;
  toProjectName: string;
  transferDate: string;
  vehicleNo: string | null;
  note: string | null;
  valuePaise?: number | null;
  status: DocStatus;
  createdBy: string;
  createdAt: string;
  itemsSummary?: string | null;
  lineCount?: number;
}

export interface TransferLine {
  lineNo: number;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  qty: string;
  onHandQty: string;
  unitCostPaise?: number | null;
  valuePaise?: number;
  short: boolean;
}

export interface TransferDetail extends TransferRow, DocCreator {
  journalEntryId: string | null;
  lines: TransferLine[];
  attachments: Attachment[];
  history: HistoryStep[];
}

// --- recoveries ----------------------------------------------------------------------------------------

export interface RecoveryRow {
  id: string;
  contractorId: string;
  contractorName: string;
  projectId: string;
  projectCode: string;
  sourceType: RecoverySource;
  sourceId: string;
  sourceNo: string;
  description: string;
  amountPaise: number;
  status: 'open' | 'recovered' | 'waived';
  raBillId?: string | null;
  raBillRef: string | null;
  recoveredOn: string | null;
  waiveReason: string | null;
  settledByName: string | null;
  settledAt: string | null;
  createdAt: string;
}

// --- reconciliation ----------------------------------------------------------------------------------

export const RECON_BUCKETS = ['opening', 'receipts', 'issues', 'toAssets', 'wastage', 'transfersIn', 'transfersOut', 'adjustments', 'closing'] as const;
export type ReconBucket = (typeof RECON_BUCKETS)[number];

export type ReconRow = {
  projectId: string;
  projectCode: string;
  projectName: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
} & { [K in `${ReconBucket}Qty`]: string } & { [K in `${ReconBucket}Paise`]?: number };

export interface Reconciliation {
  from: string;
  to: string;
  rows: ReconRow[];
  totals?: { [K in `${ReconBucket}Paise`]: number };
}

// --- assets --------------------------------------------------------------------------------------------

export interface AssetRow {
  id: string;
  tag: string;
  name: string;
  category: AssetCategory;
  itemId: string | null;
  makeModel: string | null;
  serialNo: string | null;
  qty: number;
  originalQty: number;
  costPaise?: number;
  originalCostPaise?: number;
  capitalised: boolean;
  /** The cost sits in 1210 / 1220, so a write-off credits that ledger. */
  costInBooks: boolean;
  source: 'site_stock' | 'direct';
  acquiredOn: string;
  purchaseRef: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  custodianType: CustodianType;
  custodianUserId: string | null;
  custodianContractorId: string | null;
  custodianName: string;
  condition: AssetCondition;
  lastVerifiedOn: string | null;
  verificationDueOn: string | null;
  verificationDue: boolean;
  notes: string | null;
  createdBy: string;
  createdAt: string;
}

export interface AssetEvent {
  id: string;
  event: 'register' | 'transfer' | 'custody' | 'condition' | 'verify' | 'write_off';
  date: string;
  fromProjectCode: string | null;
  toProjectCode: string | null;
  fromCustodian: string | null;
  toCustodian: string | null;
  fromCondition: string | null;
  toCondition: string | null;
  qty: number | null;
  note: string | null;
  byName: string;
  createdAt: string;
}

export interface AssetVerification {
  /** Assignment observed when this draft was created (older servers may omit it). */
  projectId?: string;
  stale?: boolean;
  id: string;
  foundQty: number;
  condition: AssetCondition;
  note: string | null;
  lat: number | null;
  lng: number | null;
  status: DocStatus;
  createdBy: string;
  byName: string;
  createdAt: string;
  recordedAt: string | null;
  attachments: Attachment[];
}

export interface AssetDetail extends AssetRow {
  updatedAt?: string;
  /** Changes on each site transfer, including a return to the same site. */
  transferId?: string;
  events: AssetEvent[];
  verifications: AssetVerification[];
  writeoffs: Array<{ id: string; docNo: string | null; writeoffDate: string; qty: number; reason: WriteoffReason; valuePaise?: number | null; status: DocStatus }>;
}

export interface WriteoffRow {
  id: string;
  docNo: string | null;
  assetId: string;
  assetTag: string;
  assetName: string;
  projectId: string;
  projectCode: string;
  writeoffDate: string;
  qty: number;
  reason: WriteoffReason;
  valuePaise?: number | null;
  status: DocStatus;
  createdBy: string;
  createdAt: string;
}

export interface WriteoffDetail extends WriteoffRow, DocCreator {
  assetQty: number | null;
  /** Pending draft belongs to an asset assignment that has since changed. */
  stale?: boolean;
  assetCostPaise?: number;
  capitalised: boolean;
  costInBooks: boolean;
  projectName: string;
  note: string;
  contractorId: string | null;
  contractorName: string | null;
  journalEntryId: string | null;
  attachments: Attachment[];
  history: HistoryStep[];
}

// --- pick lists and KPIs -----------------------------------------------------------------------------

export interface Contractor {
  id: string;
  name: string;
  trade: string | null;
}

export interface Person {
  id: string;
  name: string;
  role: string;
}

export interface InventorySummary {
  stockValuePaise: number;
  stockByProject: Array<{ projectId: string; projectCode: string; projectName: string; valuePaise: number; items: number; low: number }>;
  audits: { awaitingApproval: number; withVariance: number; flaggedLines: number; shortagePaise: number; excessPaise: number; postedThisMonth: number; netShortageThisMonthPaise: number };
  wastageMtd: { count: number; valuePaise: number; awaitingApproval: number; issuedToWorkPaise: number; pctOfIssued: number | null };
  assets: { byCondition: Partial<Record<AssetCondition, number>>; total: number; bookCostPaise: number; dueVerification: number };
  recoveries: { count: number; totalPaise: number };
  transfersAwaitingApproval: number;
  writeoffsAwaitingApproval: number;
}

/** "12.5 bag": a decimal quantity with its unit, Indian grouping, trailing zeros dropped. */
export function qtyUnit(qty: string | number, unit: string): string {
  const n = Number(qty);
  return `${n.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit}`;
}

/** A signed quantity for variances: "+2", "−5.5". */
export function signedQty(qty: string | number): string {
  const n = Number(qty);
  const s = Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  return n > 0 ? `+${s}` : n < 0 ? `−${s}` : '0';
}

export const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
