import type { AssetCategory, AssetCondition, CustodianType, DocStatus, RecoverySource, WastageReason, WriteoffReason } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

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
  assetQty: number;
  assetCostPaise?: number;
  capitalised: boolean;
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
