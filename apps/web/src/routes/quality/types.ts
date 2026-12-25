import type { AssigneeType, DefectStatus, DocStatus, QaItemResult, QaResult, QaStage, Severity, SnagCategory, Trade, WarrantyCategory } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

export const QUALITY_PATH: string = '/quality';
export const SNAGS_PATH: string = '/snags';
export const HANDOVER_PATH: string = '/handover';

export { docKey, listKey } from '../site/types';

// --- checklists and inspections ----------------------------------------------------------------

export interface TemplateRow {
  id: string;
  code: string;
  name: string;
  stage: QaStage;
  description: string | null;
  active: boolean;
  /** Pass 12, 3.10: the trade it checks; null for a whole-house check. */
  trade?: Trade | null;
  itemCount: number;
  criticalCount: number;
  inspectionCount: number;
}

export interface TemplateItem {
  lineNo: number;
  text: string;
  critical: boolean;
  hint: string | null;
}

export interface TemplateDetail extends Omit<TemplateRow, 'itemCount' | 'criticalCount'> {
  items: TemplateItem[];
}

export interface InspectionRow {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  templateId: string;
  templateName: string;
  stage: QaStage;
  inspectionDate: string;
  location: string;
  /** Pass 11, 4.4: the place picked from the site's list, or null for typed text. */
  placeId?: string | null;
  milestone: string | null;
  /** Whose work was checked; null on older inspections and site-wide checks. */
  workOrderId?: string | null;
  workOrderNo?: string | null;
  workOrderTitle?: string | null;
  contractorName?: string | null;
  projectWide?: boolean;
  reinspectionOf: string | null;
  reinspectionOfNo: string | null;
  resolvedBy: string | null;
  resolvedByNo: string | null;
  result: QaResult | null;
  note: string | null;
  status: DocStatus;
  open: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
  itemCount?: number;
  failCount?: number;
  checkedCount?: number;
  photoCount?: number;
}

export interface InspectionItem extends TemplateItem {
  result: QaItemResult | null;
  remark: string | null;
}

export interface InspectionDetail extends InspectionRow, DocCreator {
  outcome: QaResult | 'incomplete';
  items: InspectionItem[];
  reinspections: Array<{ id: string; docNo: string | null; status: DocStatus; result: QaResult | null; inspectionDate: string }>;
  attachments: Attachment[];
  history: HistoryStep[];
}

export interface QualityGate {
  projectId: string;
  milestone: string | null;
  blocked: boolean;
  reasons: string[];
}

export interface QualitySummary {
  inspections: { periodDays: number; signedOff: number; passed: number; passRatePct: number | null; openFails: number; awaitingSignoff: number; openFailList: Array<{ id: string; docNo: string | null; projectCode: string; location: string; milestone: string | null; inspectionDate: string }> };
  snags: { open: number; awaitingCheck: number; critical: number; overdue: number };
  dlpTickets: { open: number; awaitingCheck: number; overdue: number };
  fixesAwaitingCheck: number;
  handovers: { awaitingIssue: number; issued: number; unitsInDlp: number };
  warranties: { alertDays: number; expiring: number; expiringList: Array<{ id: string; item: string; projectCode: string; unit: string | null; endsOn: string }> };
}

// --- snags, tickets and their fixes --------------------------------------------------------------

export interface Fix {
  id: string;
  note: string;
  status: DocStatus;
  createdBy: string;
  byName: string;
  createdAt: string;
  updatedAt: string;
  attachments: Attachment[];
  history: HistoryStep[];
}

interface DefectBase {
  id: string;
  docNo: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  description: string;
  category: SnagCategory;
  severity: Severity;
  dueDate: string | null;
  status: DefectStatus;
  closedAt: string | null;
  overdue: boolean;
  photoCount: number;
  createdBy: string;
  createdAt: string;
}

export interface SnagRow extends DefectBase {
  unit: string;
  location: string;
  /** Pass 11, 4.4: the place picked from the site's list, or null for typed text. */
  placeId?: string | null;
  assigneeType: AssigneeType;
  assigneeUserId: string | null;
  assigneeContractorId: string | null;
  assigneeName: string;
  /** Pass 8, 4.4: last sent to the contractor on WhatsApp, and by whom. */
  notifiedAt?: string | null;
  notifiedByName?: string | null;
}

export interface DefectExtras {
  createdByName: string | null;
  attachments: Attachment[];
  fixes: Fix[];
}
export type SnagDetail = SnagRow & DefectExtras;

export interface TicketRow extends DefectBase {
  handoverId: string;
  handoverNo: string | null;
  unit: string;
  dlpEndsOn: string;
  reportedOn: string;
  reportedBy: string;
  contact: string | null;
  contractorId: string | null;
  contractorName: string | null;
}
export type TicketDetail = TicketRow & DefectExtras;

// --- handover and warranties -----------------------------------------------------------------------

export interface ChecklistLine {
  label: string;
  handed: boolean;
  note: string | null;
}

export interface HandoverRow {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  siteAddress: string | null;
  clientName: string | null;
  clientAddress: string | null;
  unit: string;
  handoverDate: string;
  receivedBy: string;
  dlpMonths: number;
  dlpEndsOn: string;
  checklist: ChecklistLine[];
  notes: string | null;
  status: DocStatus;
  issuedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
  openSnags?: number;
  openTickets?: number;
  /** Pass 10, 4.1: where the defect repair months came from, and the reason for fewer. */
  dlpSource?: 'agreement' | 'development' | 'setting' | null;
  dlpReason?: string | null;
  dlpAgreementNo?: string | null;
  /** Pass 10, 4.5: the joint inspection at the end of the defect repair period. */
  dlpEndInspectedOn?: string | null;
  dlpEndNote?: string | null;
}

export interface HandoverDetail extends HandoverRow, DocCreator {
  certificateSnapshot?: {
    version: 1;
    projectCode: string;
    projectName: string;
    siteAddress: string | null;
    clientName: string | null;
    clientAddress: string | null;
    company: HandoverDetail['company'];
    warranties: HandoverDetail['warranties'];
    closedSnags: number;
    dlpAgreementNo?: string | null;
  } | null;
  company: { name: string; address: string; gstin: string | null };
  snags: { total: number; closed: number; pending: Array<{ id: string; docNo: string; location: string; description: string; severity: Severity; status: DefectStatus; dueDate: string | null }> };
  warranties: Array<{ id: string; item: string; category: WarrantyCategory; vendorName: string | null; startDate: string; endsOn: string; reference: string | null }>;
  tickets: Array<{ id: string; docNo: string; reportedOn: string; description: string; status: DefectStatus; dueDate: string }>;
  dlpActive: boolean;
  history: HistoryStep[];
  /** Pass 9, 4.3: what the client of the unit's booking still owes (office roles; null for a supervisor or with no booking). */
  clientBalance?: HandoverClientBalance | null;
  /** Pass 9, 4.3: the owner's decision to hand over with money due. */
  duesAck?: { paise: number; note: string; byName: string | null } | null;
  /** Review I-2: the booking chosen for the handover, or the owner's reason that there is none. */
  bookingId?: string | null;
  noBookingReason?: string | null;
  /** Pass 12, 3.11: 'works' for a works job's completion note; 'unit' otherwise. */
  kind?: 'unit' | 'works';
  /** Review I-2: the project's live bookings, when the handover matches none of them (office roles). */
  /**
   * Re-review N-1: `managerMay` (same unit, or no unit: a manager may choose it; else the owner)
   * and `linkedTo` (the unit of another live handover already on it: nobody may choose it).
   */
  /** Pass 10, 4.3: the signed certificate and the test records, filed in Documents. */
  papers?: import('./HandoverPapers').HandoverPapersData;
  /** Pass 10, 4.5: retention still held on the site (office roles only). */
  retentionHeld?: Array<{ partyId: string; partyName: string; heldPaise: number; dueOn: string | null }>;
  /** Pass 10, 4.12: equipment still on hire on the site (3.2), without rate or charge. */
  openHires?: Array<{ id: string; description: string; partyName: string; expectedOffHire: string | null; daysOver: number }>;
  bookingChoices?: Array<{ id: string; bookingNo: string; unitNo: string | null; clientName: string; managerMay?: boolean; linkedTo?: string | null }>;
}

export interface HandoverClientBalance {
  bookingId: string;
  bookingNo: string;
  agreedPaise: number;
  extrasAgreedPaise: number;
  demandedPaise: number;
  receivedPaise: number;
  notDemandedPaise: number;
  /** Review C-1: of the not-yet-demanded, what has a demand raised and waiting for approval. */
  inApprovalPaise?: number;
  duePaise: number;
  /** Pass 10, 4.12: agreed credits waiting for the last demand, with GST (already off what is not demanded). */
  creditsWaitingPaise?: number;
  /** Pass 10, 4.12: posted credit notes, counted against what is due. */
  creditedPaise?: number;
}

export interface WarrantyRow {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  unit: string | null;
  item: string;
  category: WarrantyCategory;
  vendorId: string | null;
  vendorName: string | null;
  contact: string | null;
  startDate: string;
  periodMonths: number;
  endsOn: string;
  reference: string | null;
  notes: string | null;
  active: boolean;
  createdBy: string;
  createdAt: string;
  daysLeft: number;
  state: 'active' | 'expiring' | 'expired' | 'retired';
}

export interface WarrantyList {
  alertDays: number;
  asOf: string;
  rows: WarrantyRow[];
}

export interface WarrantyDetail extends WarrantyRow {
  attachments: Attachment[];
}

export interface RetentionGate {
  blocked: boolean;
  reasons: string[];
  handedOverUnits: number;
  dlpEndsOn: string | null;
  dlpExpired: boolean;
  openTickets: Array<{ id: string; docNo: string; unit: string; description: string; status: string; dueDate: string; contractorName: string | null }>;
}

/** "in 12 days", "today", "3 days ago"; past 90 days in months ("in 11 months"), past two years in years ("in 4.9 years"). */
export function daysWord(n: number): string {
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  const d = Math.abs(n);
  const span = d <= 90 ? `${d} days` : d < 730 ? `${Math.round(d / 30.44)} months` : `${(d / 365.25).toFixed(1).replace(/\.0$/, '')} years`;
  return n > 0 ? `in ${span}` : `${span} ago`;
}
