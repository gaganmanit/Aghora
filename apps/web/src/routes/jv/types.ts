import type { AuthorityStatus, DocStatus, JvApprovalKind, JvShareModel, JvStatus, TrancheKind, TrancheState } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

export const JV_PATH = '/jv';
export const JV_ROOT = ['jv'] as const;
export const JV_LIST_KEY = ['jv', 'list'] as const;
export const JV_SUMMARY_KEY = ['jv', 'summary'] as const;
export const jvKey = (id: string) => ['jv', 'agreement', id] as const;
export const jvApprovalKey = (id: string) => ['doc', 'jv_approval', id] as const;

export interface JvRow {
  id: string;
  code: string;
  name: string;
  village: string;
  tehsil: string | null;
  district: string;
  khasraNos: string;
  areaSqft: string;
  shareModel: JvShareModel;
  ownerShareBps: number;
  depositPaise: number;
  advancePaise: number;
  agreementDate: string | null;
  status: JvStatus;
  projectId: string | null;
  projectCode: string | null;
  projectName: string | null;
  notes: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  landowners: string[];
  scheduledPaise: number;
  paidPaise: number;
  overdueTranches: number;
  dueTranches: number;
  nextDue: Tranche | null;
  approvalsTotal: number;
  approvalsSigned: number;
  approvalsExpiring: number;
  approvalsExpired: number;
}

export interface Landowner {
  id: string;
  lineNo: number;
  name: string;
  phone: string | null;
  pan: string | null;
  address: string | null;
  shareBps: number;
}

export interface TranchePayment {
  trancheId: string;
  amountPaise: number;
  voucherId: string;
  voucherNo: string | null;
  status: DocStatus;
  date: string;
}

export interface Tranche {
  id: string;
  agreementId: string;
  lineNo: number;
  name: string;
  kind: TrancheKind;
  amountPaise: number;
  dueDate: string | null;
  requires: JvApprovalKind[];
  paidPaise: number;
  pendingPaise: number;
  payments: TranchePayment[];
  /** Pass 11, 2.6: the payment made before the ERP, from the opening. */
  beforeErp?: { amountPaise: number; paidOn: string; reference: string; openingNo: string | null; posted: boolean } | null;
  state: TrancheState;
  blockedBy: JvApprovalKind[];
}

export interface JvApprovalRow {
  id: string;
  agreementId: string;
  kind: JvApprovalKind;
  label: string;
  authorityStatus: AuthorityStatus;
  authority: string | null;
  refNo: string | null;
  appliedOn: string | null;
  grantedOn: string | null;
  validUntil: string | null;
  notes: string | null;
  status: DocStatus;
  docNo: string | null;
  updatedAt: string;
  fileCount: number;
  daysLeft: number | null;
  expired: boolean;
  expiring: boolean;
}

export interface JvDetail extends Omit<JvRow, 'landowners' | 'scheduledPaise' | 'paidPaise' | 'overdueTranches' | 'dueTranches' | 'nextDue' | 'approvalsTotal' | 'approvalsSigned' | 'approvalsExpiring' | 'approvalsExpired'> {
  landowners: Landowner[];
  tranches: Tranche[];
  approvals: JvApprovalRow[];
  /** Pass 7, 2.7: area-share JVs only; null for a revenue share or no linked project. */
  landownerAreaSqft?: number | null;
  targetAreaSqft?: number | null;
  totalSaleableSqft?: number | null;
}

export interface JvApprovalDetail extends JvApprovalRow, DocCreator {
  createdAt: string;
  agreement: { id: string; code: string; name: string };
  attachments: Attachment[];
  history: HistoryStep[];
}

export interface JvSummary {
  asOf: string;
  parcels: { total: number; active: number; negotiation: number; areaSqft: number };
  money: { scheduledPaise: number; paidPaise: number };
  tranchesDue30: { count: number; amountPaise: number };
  tranchesOverdue: { count: number; amountPaise: number };
  approvals: { pending: number; awaitingSignOff: number; expiring: number; expired: number };
}

/** Acres from sq ft, for land people think of in acres. */
export const acres = (sqft: string | number) => `${(Number(sqft) / 43_560).toLocaleString('en-IN', { maximumFractionDigits: 2 })} acres`;

/** Pass 7, 2.8: GET /api/jv/:id/landowner-statement (revenue-share JVs). */
export interface LandownerStatement {
  collectionsPaise: number;
  shareBps: number;
  sharePaise: number;
  advancePaidPaise: number;
  depositPaidPaise: number;
  balancePaise: number;
  note: string;
}
export const landownerStatementKey = (id: string) => [...jvKey(id), 'landowner-statement'] as const;
