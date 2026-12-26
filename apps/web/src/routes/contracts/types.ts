import type { ContractModel, ContractorModel, DocStatus, MeasureType, RaDeductionKind, TdsSection, PayStatus, ProjectCess, Trade } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

export const CONTRACTORS_PATH: string = '/contractors';
export const NORMS_PATH: string = '/contractors/norms';
export const WORK_ORDERS_PATH: string = '/work-orders';
export const MEASUREMENTS_PATH: string = '/measurements';
export const RA_BILLS_PATH: string = '/ra-bills';

export const CONTRACTORS_KEY = ['contractors'] as const;
export const contractorKey = (id: string) => ['contractors', id] as const;
export const NORMS_KEY = ['norms'] as const;
export const RATE_CARDS_KEY = ['rate-cards'] as const;
export const woKey = (id: string) => ['doc', 'work_order', id] as const;
export const WO_LISTS_KEY = ['docs', 'work_order'] as const;
export const mbKey = (id: string) => ['doc', 'measurement', id] as const;
export const MB_LISTS_KEY = ['docs', 'measurement'] as const;
export const raKey = (id: string) => ['doc', 'ra_bill', id] as const;
export const RA_LISTS_KEY = ['docs', 'ra_bill'] as const;
export const CONTRACTS_SUMMARY_KEY = ['contracts', 'summary'] as const;

/** Every query a contracts change can make stale. */
export const CONTRACT_KEYS = [CONTRACTORS_KEY, WO_LISTS_KEY, MB_LISTS_KEY, RA_LISTS_KEY, CONTRACTS_SUMMARY_KEY, ['doc', 'work_order']] as const;

export interface ContractorRow {
  id: string;
  name: string;
  trade: string | null;
  trades: string | null;
  /** Pass 12, 4.1: the trades of the trade list this contractor takes. */
  tradeKeys?: Trade[];
  model: ContractorModel | null;
  active: boolean;
  // Office only:
  gstin?: string | null;
  pan?: string | null;
  stateCode?: string | null;
  phone?: string | null;
  defaultRetentionBps?: number | null;
  tdsSection?: TdsSection | null;
  openWorkOrders?: number;
  workOrderValuePaise?: number;
  billedGrossPaise?: number;
  pendingBills?: number;
  payablePaise?: number;
  retentionHeldPaise?: number;
  advanceOutstandingPaise?: number;
}

export interface ContractorProfile {
  partyId: string;
  model: ContractorModel;
  trades: string | null;
  tradeKeys?: Trade[];
  defaultRetentionBps: number;
  tdsSection: TdsSection | null;
  notes: string | null;
}

export interface RateItem {
  id: string;
  rateCardId: string;
  lineNo: number;
  description: string;
  uom: string;
  measureType: MeasureType;
  ratePaise: number;
  gstBps: number;
  sac: string | null;
  normId: string | null;
  active: boolean;
  /** Pass 12, 4.1: the trade of the work, from the trade list. */
  trade?: Trade | null;
}

export interface RateCard {
  id: string;
  contractorId: string;
  contractorName?: string;
  title: string;
  validFrom: string;
  notes: string | null;
  active: boolean;
  items: RateItem[];
}

export interface ContractorDetail {
  id: string;
  name: string;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  phone: string | null;
  address: string | null;
  trade: string | null;
  active: boolean;
  profile: ContractorProfile | null;
  suggestedTdsSection: TdsSection | null;
  rateCards: RateCard[];
  workOrders: Array<{
    id: string;
    docNo: string | null;
    title: string;
    projectId: string;
    projectCode: string;
    woDate: string;
    contractModel: ContractModel;
    valuePaise: number;
    status: DocStatus;
    workStatus: 'open' | 'closed';
  }>;
  raBills: Array<{
    id: string;
    docNo: string | null;
    raSeq: number;
    workOrderId: string;
    woNo: string | null;
    billDate: string;
    grossPaise: number;
    netPayablePaise: number;
    retentionPaise: number;
    status: DocStatus;
  }>;
  openWorkOrders: number;
  workOrderValuePaise: number;
  billedGrossPaise: number;
  pendingBills: number;
  payablePaise: number;
  retentionHeldPaise: number;
  advanceOutstandingPaise: number;
}

export interface Norm {
  id: string;
  name: string;
  activityUom: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemUom: string;
  qtyPerUnit: string;
  tolerancePct: number;
  active: boolean;
}

export interface WoSummary extends DocCreator {
  id: string;
  docNo: string | null;
  contractorId: string;
  contractorName: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  rateCardId: string;
  rateCardTitle: string;
  contractModel: ContractModel;
  title: string;
  scope: string | null;
  woDate: string;
  startDate: string | null;
  endDate: string | null;
  retentionBps?: number;
  advancePaise?: number;
  advanceRecoveryBps?: number;
  tdsSection?: TdsSection | null;
  terms: string | null;
  valuePaise?: number;
  status: DocStatus;
  workStatus: 'open' | 'closed';
  closeReason: string | null;
  closedAt: string | null;
  issuedAt: string | null;
  createdAt: string;
  itemCount?: number;
  measuredPct?: number;
  billedGrossPaise?: number;
}

export interface WoItem {
  id: string;
  lineNo: number;
  rateItemId: string;
  description: string;
  uom: string;
  measureType: MeasureType;
  qty: string;
  ratePaise?: number;
  cardRatePaise?: number;
  gstBps?: number;
  sac?: string | null;
  normId: string | null;
  normName: string | null;
  amountPaise?: number;
  rateOverride?: boolean;
  verifiedQty: string;
  pendingQty: string;
  billedQty: string;
  reportedQty: string;
  unbilledQty: string;
  verifiedValuePaise?: number;
  /** Pass 11, 3.4: done and settled before the ERP; counts towards the quantity, never billed. */
  beforeErpQty?: string;
  exceeds: boolean;
  /** Pass 12, 4.2: the works job line this item does, and why his rate is above our cost (office). */
  jobLineId?: string | null;
  jobLineNo?: number | null;
  jobLineDescription?: string | null;
  overCostReason?: string | null;
}

export interface Milestone {
  id: string;
  lineNo: number;
  name: string;
  dueDate: string | null;
  shareBps: number | null;
  status: 'pending' | 'achieved';
  achievedOn: string | null;
  note: string | null;
}

export interface WoDetail extends WoSummary {
  updatedAt: string;
  contractor: {
    name: string;
    gstin: string | null;
    pan: string | null;
    stateCode: string | null;
    phone: string | null;
    address: string | null;
  };
  site: {
    code: string;
    name: string;
    siteAddress: string | null;
    stateCode: string;
  };
  items: WoItem[];
  milestones: Milestone[];
  measurements: Array<{
    id: string;
    docNo: string | null;
    mbDate: string;
    status: DocStatus;
    raBillId: string | null;
    /** Set once the bill is approved and numbered. */
    raBillNo: string | null;
    lineCount: number;
  }>;
  raBills?: Array<{
    id: string;
    docNo: string | null;
    raSeq: number;
    billDate: string;
    grossPaise: number;
    netPayablePaise: number;
    status: DocStatus;
  }>;
  retentionHeldPaise?: number;
  verifiedValuePaise?: number;
  advanceRecoveredPaise?: number;
  advanceOutstandingPaise?: number;
  advancePaidPaise?: number;
  /** Pass 12, 4.3: advances from before the ERP applied to this order (office only). */
  openingAdvanceAppliedPaise?: number;
  openingAdvances?: Array<{ id: string; openingRowId: string; amountPaise: number; recoveryBps: number; appliedAt: string }>;
  hasRateOverride?: boolean;
  /** Office only: the order's variations, oldest first (Pass 7, 4.3). */
  variations?: WoVariation[];
  attachments: Attachment[];
  history: HistoryStep[];
}

export interface MbSummary extends DocCreator {
  id: string;
  docNo: string | null;
  workOrderId: string;
  woNo: string | null;
  woTitle: string;
  projectId: string;
  projectCode: string;
  contractorId: string;
  contractorName: string;
  mbDate: string;
  status: DocStatus;
  raBillId: string | null;
  raBillNo: string | null;
  createdAt: string;
  lineCount: number;
  summary: string | null;
}

export interface MbLine {
  id: string;
  lineNo: number;
  woItemId: string;
  itemDescription: string;
  uom: string;
  measureType: MeasureType;
  location: string | null;
  description: string | null;
  nos: string;
  length: string | null;
  breadth: string | null;
  height: string | null;
  qty: string;
  deduction: boolean;
}

export interface MbAbstract {
  woItemId: string;
  description: string;
  uom: string;
  measureType: MeasureType;
  contractQty: string;
  previousQty: string;
  thisQty: string;
  cumulativeQty: string;
  exceeds: boolean;
}

export interface MbDetail extends Omit<MbSummary, 'lineCount' | 'summary'> {
  contractModel: ContractModel;
  projectName: string;
  notes: string | null;
  verifiedAt: string | null;
  raBillStatus: DocStatus | null;
  updatedAt: string;
  lines: MbLine[];
  abstract: MbAbstract[];
  attachments: Attachment[];
  history: HistoryStep[];
}

export interface RaSummary extends DocCreator {
  id: string;
  docNo: string | null;
  raSeq: number;
  workOrderId: string;
  woNo: string | null;
  woTitle: string;
  contractorId: string;
  contractorName: string;
  projectId: string;
  projectCode: string;
  billDate: string;
  grossPaise: number;
  totalPaise: number;
  retentionPaise: number;
  deductionsPaise: number;
  netPayablePaise: number;
  status: DocStatus;
  createdAt: string;
  /** Pass 8, 3.5: paid, part paid or unpaid (posted bills, first in, first out over the contractor's bills). */
  payStatus?: { status: PayStatus; openPaise: number } | null;
}

export interface RaLine {
  lineNo: number;
  woItemId: string;
  description: string;
  uom: string;
  measureType: MeasureType;
  ratePaise: number;
  gstBps: number;
  contractQty: string;
  prevQty: string;
  thisQty: string;
  cumulativeQty: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export interface RaDeduction {
  lineNo: number;
  kind: RaDeductionKind;
  reason: string;
  amountPaise: number;
  /** The site recovery (wastage or a lost tool) this line deducts, if any. */
  recoveryId: string | null;
}

/** GET /api/wastage/recoverable?contractorId=: the contractor's open site recoveries, oldest first. */
export interface Recoverable {
  contractorId: string;
  totalPaise: number;
  recoveries: Array<{
    id: string;
    projectId: string;
    projectCode: string;
    sourceType: 'wastage' | 'asset_writeoff';
    sourceNo: string;
    description: string;
    amountPaise: number;
    createdAt: string;
    /** A draft or pending RA bill that already deducts it. */
    heldBy: { raBillId: string; raSeq: number; status: string } | null;
  }>;
}
export const recoverableKey = (contractorId: string) => ['wastage', 'recoverable', contractorId] as const;

export interface RaAmounts {
  grossPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  retentionPaise: number;
  tdsPaise: number;
  advanceRecoveryPaise: number;
  deductionsPaise: number;
  netPayablePaise: number;
}

export interface RaDetail extends RaSummary, RaAmounts {
  /** Pass 12, 4.5: the 194C limits in Settings against this bill (a warning only), or null. */
  tdsLimitNote?: string | null;
  /** Pass 11, 3.8: the day the books take the bill (the bill date unless its month was locked). */
  postingDate?: string;
  updatedAt?: string;
  woDate: string;
  woValuePaise: number;
  contractModel: ContractModel;
  projectName: string;
  fy: string;
  contractorBillNo: string | null;
  placeOfSupply: string;
  interState: boolean;
  gstRegistered: boolean;
  itcEligible: boolean;
  retentionBps: number;
  tdsSection: TdsSection | null;
  tdsBps: number;
  previousGrossPaise: number;
  notes: string | null;
  journalEntryId: string | null;
  contractor: {
    name: string;
    gstin: string | null;
    pan: string | null;
    stateCode: string | null;
    phone: string | null;
    address: string | null;
  };
  site: {
    code: string;
    name: string;
    siteAddress: string | null;
    stateCode: string;
  };
  lines: RaLine[];
  deductions: RaDeduction[];
  measurements: Array<{ id: string; docNo: string | null; mbDate: string }>;
  cumulativeGrossPaise: number;
  attachments: Attachment[];
  history: HistoryStep[];
}

/** GET /api/work-orders/:id/ra-preview: the bill as it would be made today. */
export interface RaPreview extends RaAmounts {
  /** Pass 12, 4.5: the 194C limits in Settings against this bill (a warning only), or null. */
  tdsLimitNote?: string | null;
  contractorId: string;
  interState: boolean;
  gstRegistered: boolean;
  itcEligible: boolean;
  retentionBps: number;
  tdsSection: TdsSection | null;
  tdsBps: number;
  previousGrossPaise: number;
  lines: Array<Omit<RaLine, 'measureType'>>;
  measurements: Array<{ id: string; docNo: string | null; mbDate: string }>;
  advance: {
    agreedPaise: number;
    outstandingPaise: number;
    onLedgerPaise: number;
    defaultPaise: number;
  };
  /** Material against the norm, per material a norm on the order names (Pass 7, 4.4). */
  materialCheck?: MaterialCheckRow[];
}

export interface MaterialCheckRow {
  itemId: string;
  itemName: string;
  uom: string;
  normQtyPerUnit: string;
  tolerancePct: number;
  measuredQtyToDate: string;
  expectedQty: string;
  allowedQty: string;
  issuedQtyToDate: string;
  excessQty: string;
  avgRatePaise: number;
  excessValuePaise: number;
  deductedBeforePaise: number;
  suggestedPaise: number;
  /** The contractor's orders on the site using this material that still count (open, or given material after closing). */
  orderCount?: number;
  /** Pass 8, 3.4: given to the contractor without naming an order. Above 0 with several orders, the row is their total and nothing is suggested. */
  unassignedQty?: string;
}

export interface ContractsSummary {
  asOf: string;
  fy: string;
  workOrders: {
    active: number;
    activeValuePaise: number;
    awaitingApproval: number;
    drafts: number;
  };
  raBills: {
    pending: number;
    pendingNetPaise: number;
    pendingTotalPaise: number;
    drafts: number;
    approvedFy: number;
    approvedFyGrossPaise: number;
    approvedFyNetPaise: number;
    deductionsFyPaise: number;
  };
  retentionHeldPaise: number;
  advanceOutstandingPaise: number;
  contractorPayablePaise: number;
  measurements: {
    awaitingVerification: number;
    drafts: number;
    verifiedUnbilled: number;
    oldestAwaitingDate: string | null;
  };
  /** Pass 9, 3.5: the 1% construction cess of each active site. */
  cess?: Array<ProjectCess & { projectCode: string; projectName: string }>;
}

/** Status a work order shows: once issued, open or closed. */
export const woDisplayStatus = (w: Pick<WoSummary, 'status' | 'workStatus'>) => (w.status === 'posted' ? (w.workStatus === 'closed' ? 'closed' : 'issued') : w.status);
/** A measurement sheet once verified: waiting to be billed, on a bill still in approval, or billed (the bill posted). */
export const mbDisplayStatus = (m: Pick<MbSummary, 'status' | 'raBillId' | 'raBillNo'>) =>
  m.status === 'posted' ? (m.raBillId ? (m.raBillNo ? 'billed' : 'in_billing') : 'verified_mb') : m.status;

export const woVariationKey = (id: string) => ['doc', 'wo_variation', id] as const;

/** One line of a work order variation: a new quantity for an order item, or a new rate-card item. */
export interface WoVariationLine {
  lineNo: number;
  woItemId: string | null;
  rateItemId: string | null;
  newItemId: string | null;
  isNew: boolean;
  description: string;
  unit: string;
  qty: string;
  ratePaise: number;
  /** New items: the rate card's rate (a different agreed rate needs the approver's reason). */
  cardRatePaise: number | null;
  /** The order's quantity this line replaced, once approved. */
  prevQty: string | null;
  /** Before approval: the order's quantity now. */
  orderQty: string | null;
}

export interface WoVariation extends DocCreator {
  id: string;
  workOrderId: string;
  variationNo: number;
  reason: string;
  status: DocStatus;
  docNo: string | null;
  createdAt: string;
  updatedAt: string;
  lines: WoVariationLine[];
}

export interface WoVariationDetail extends WoVariation {
  woNo: string | null;
  woTitle: string;
  projectId: string;
  projectCode: string;
  contractorName: string;
  history: HistoryStep[];
}

/** Pass 12, 4.1: an item of the trade asked for, with our cost beside it for owners and managers. */
export interface TradeItem {
  rateItemId: string;
  rateCardId: string;
  cardTitle: string;
  description: string;
  uom: string;
  measureType: MeasureType;
  ratePaise: number;
  ourCostLowPaise?: number | null;
  ourCostHighPaise?: number | null;
  aboveCost?: boolean;
}
export type ContractorByTrade = ContractorRow & { tradeItems: TradeItem[] };
