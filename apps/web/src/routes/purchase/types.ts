import type { DocStatus, ItemCategory, PoReceiptStatus, VerificationStatus } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
export const INDENTS_PATH: string = '/indents';
export const PURCHASE_ORDERS_PATH: string = '/purchase-orders';
export const DELIVERIES_PATH: string = '/deliveries';
export const STOCK_PATH: string = '/stock';
export const VENDORS_PATH: string = '/vendors';
export const ITEMS_PATH: string = '/items';

// --- items and vendors -----------------------------------------------------------------------------

export interface Item {
  id: string;
  code: string;
  name: string;
  category: ItemCategory;
  uom: string;
  hsnSac: string | null;
  gstBps: number;
  reorderLevel: string | null;
  active: boolean;
  /** Pass 13, 1.6: deliveries ask for brand, batch and a test certificate. */
  needsCertificate?: boolean;
  createdAt: string;
}

export const CATEGORY_LABEL: Record<ItemCategory, string> = {
  material: 'Material',
  tool: 'Tool',
  machinery: 'Machinery',
  consumable: 'Consumable',
};

/** A vendor's agreed rate for an item. */
export interface VendorItem {
  id: string;
  vendorId: string;
  vendorName: string;
  verificationStatus: VerificationStatus;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  category: ItemCategory;
  ratePaise: number;
  gstBps: number;
  preferredRank: number;
  validFrom: string;
  active: boolean;
  /** Conditional edit token; older cached responses may omit it. */
  updatedAt?: string;
}

/** GET /api/items/:id */
export interface ItemDetail extends Item {
  unitLocked?: boolean;
  vendors: Array<Pick<VendorItem, 'id' | 'vendorId' | 'vendorName' | 'verificationStatus' | 'ratePaise' | 'gstBps' | 'preferredRank' | 'validFrom' | 'active'>>;
  stock: Array<{ projectId: string; qty: string }>;
}

/** GET /api/vendors */
export interface VendorRow {
  id: string;
  name: string;
  tradeName: string | null;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  phone: string | null;
  address: string | null;
  creditDays: number | null;
  verificationStatus: VerificationStatus;
  verifiedAt: string | null;
  active: boolean;
  itemCount: number;
  openOrders: number;
  openValuePaise: number;
}

export interface VendorVisit {
  id: string;
  vendorId: string;
  outcome: 'verified' | 'rejected';
  note: string | null;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  status: DocStatus;
  createdBy: string;
  createdByName: string;
  createdByRole: string;
  createdAt: string;
  recordedAt: string | null;
  attachments: Attachment[];
}

/** GET /api/vendors/:id */
export interface VendorProfile {
  id: string;
  verificationRevision?: string;
  name: string;
  tradeName: string | null;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  phone: string | null;
  address: string | null;
  bank: { accountName?: string; accountNo: string; ifsc: string; bankName?: string } | null;
  creditDays: number | null;
  msmeType?: 'micro' | 'small' | 'medium' | null;
  udyamNo?: string | null;
  verificationStatus: VerificationStatus;
  verificationId: string | null;
  active: boolean;
  verification: VendorVisit | null;
  verifications: VendorVisit[];
  items: VendorItem[];
  orders: { issued: number; openValuePaise: number };
}

// --- indents ---------------------------------------------------------------------------------------

export type IndentOrderStatus = 'none' | 'partial' | 'ordered';

export interface IndentSummary extends DocCreator {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  requiredBy: string;
  note: string | null;
  status: DocStatus;
  createdAt: string;
  updatedAt: string;
  lineCount: number;
  itemsSummary: string | null;
  orderStatus: IndentOrderStatus;
}

export interface IndentLine {
  id: string;
  lineNo: number;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  qty: string;
  note: string | null;
  orderedQty: string;
}

/** GET /api/indents/:id */
export interface IndentDetail extends Omit<IndentSummary, 'lineCount' | 'itemsSummary'> {
  lines: IndentLine[];
  orders: Array<{ id: string; docNo: string | null; status: DocStatus; receiptStatus: PoReceiptStatus; poDate: string }>;
  history: HistoryStep[];
}

// --- purchase orders -------------------------------------------------------------------------------

/** Money fields are absent in a supervisor's view. */
export interface PoSummary extends DocCreator {
  id: string;
  docNo: string | null;
  vendorId: string;
  vendorName: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  poDate: string;
  expectedDate: string | null;
  placeOfSupply: string;
  interState: boolean;
  terms: string | null;
  notes: string | null;
  taxablePaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
  roundOffPaise?: number;
  totalPaise?: number;
  status: DocStatus;
  receiptStatus: PoReceiptStatus;
  shortCloseReason: string | null;
  issuedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lineCount?: number;
  /** 0-100. */
  receivedPct?: number;
}

export interface PoLine {
  id: string;
  lineNo: number;
  itemId: string;
  itemCode: string;
  description: string;
  hsnSac: string | null;
  unit: string;
  qty: string;
  ratePaise?: number;
  gstBps: number;
  taxablePaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
  /** Pass 13, 1.6: deliveries of this item ask for brand, batch and a test certificate. */
  needsCertificate?: boolean;
  receivedQty: string;
  rejectedQty: string;
  billedQty?: string;
  indentLineId: string | null;
  indentId: string | null;
  indentNo: string | null;
}

/** GET /api/purchase-orders/:id */
export interface PoDetail extends PoSummary {
  /** Pass 9, 1.7: last sent to the supplier on WhatsApp. */
  sentAt?: string | null;
  sentBy?: string | null;
  sentByName?: string | null;
  vendor: {
    name: string;
    tradeName: string | null;
    gstin?: string | null;
    pan?: string | null;
    stateCode?: string | null;
    phone: string | null;
    address?: string | null;
    creditDays?: number | null;
    verificationStatus?: VerificationStatus;
  };
  site: { code: string; name: string; siteAddress: string | null; stateCode: string };
  lines: PoLine[];
  receipts: Array<{ id: string; docNo: string | null; grnDate: string; challanNo: string | null; vehicleNo: string | null; status: DocStatus; acceptedValuePaise?: number }>;
  bills?: Array<{ id: string; billNo: string; billDate: string; status: DocStatus; docNo: string | null; totalPaise: number }>;
  attachments?: Attachment[];
  history: HistoryStep[];
  /** Accepted changes so far (0 for an order never changed). */
  amendmentNo?: number;
  /** A change waiting for approval (office roles only). */
  pendingAmendment?: {
    /** Sent back with the decision, so a change replaced meanwhile is refused. */
    id: string;
    reason: string;
    lines: Array<{ lineId?: string; itemId?: string; qty: string; ratePaise: number; gstBps?: number }>;
    proposedBy: string;
    proposedAt: string;
    oldTotalPaise: number;
    newTotalPaise: number;
  } | null;
  amendments?: Array<{
    amendmentNo: number;
    reason: string;
    oldTotalPaise?: number;
    newTotalPaise?: number;
    createdBy?: string;
    createdAt?: string;
    approvedBy?: string | null;
    approvedAt: string | null;
  }>;
}

/** GET /api/purchase-orders/:id/billable */
export interface PoBillable {
  purchaseOrderId: string;
  docNo: string | null;
  vendorId: string;
  projectId: string;
  status: DocStatus;
  lines: Array<{
    poLineId: string;
    itemId: string;
    description: string;
    hsnSac: string | null;
    unit: string;
    ratePaise: number;
    gstBps: number;
    orderedQty: string;
    receivedQty: string;
    billedQty: string;
    billableQty: string;
  }>;
}

/**
 * One word for where an order stands: its workflow status until it is issued (approved),
 * then how much has arrived.
 */
export function poDisplayStatus(po: Pick<PoSummary, 'status' | 'receiptStatus'>): string {
  if (po.status !== 'posted') return po.status;
  return po.receiptStatus === 'open' ? 'issued' : po.receiptStatus;
}

/** Approved indents by how much is on order; others by workflow status. */
export function indentDisplayStatus(i: Pick<IndentSummary, 'status' | 'orderStatus'>): string {
  if (i.status !== 'posted') return i.status;
  return i.orderStatus === 'ordered' ? 'ordered' : i.orderStatus === 'partial' ? 'partly_ordered' : 'approved';
}

// --- deliveries (GRN) and stock --------------------------------------------------------------------

export interface GrnSummary extends DocCreator {
  id: string;
  docNo: string | null;
  /** Null while a delivery recorded without an order waits for one (Pass 9, 1.5). */
  purchaseOrderId: string | null;
  poNo: string | null;
  projectId: string;
  projectCode: string;
  vendorId: string;
  vendorName: string;
  grnDate: string;
  challanNo: string | null;
  vehicleNo: string | null;
  acceptedValuePaise?: number;
  status: DocStatus;
  createdAt: string;
  itemsSummary: string | null;
  hasRejection: boolean;
  /** Pass 9, 1.5: the live order made from a delivery that waits for one, and its status. */
  orderId?: string | null;
  orderStatus?: DocStatus | null;
}

export interface GrnLine {
  lineNo: number;
  /** Null (with orderedQty and previouslyAcceptedQty) while the delivery waits for its order. */
  poLineId: string | null;
  itemId: string;
  itemCode: string;
  description: string;
  unit: string;
  orderedQty: string | null;
  previouslyAcceptedQty: string | null;
  receivedQty: string;
  rejectedQty: string;
  rejectReason: string | null;
  /** Pass 13, 1.6: brand, batch and certificate (items that need one). */
  needsCertificate?: boolean;
  brand?: string | null;
  grade?: string | null;
  batch?: string | null;
  certificateFileId?: string | null;
  noCertificateReason?: string | null;
  acceptedQty: string;
  ratePaise?: number;
  valuePaise?: number;
}

/** GET /api/grns/:id */
export interface GrnDetail extends Omit<GrnSummary, 'itemsSummary' | 'hasRejection'> {
  projectName: string;
  notes: string | null;
  journalEntryId?: string | null;
  postedAt: string | null;
  updatedAt: string;
  /** Pass 9, 1.5: recorded without an order and still waiting for one. */
  waitingForOrder?: boolean;
  lines: GrnLine[];
  attachments?: Attachment[];
  history: HistoryStep[];
}

export interface StockBalance {
  projectId: string;
  projectCode: string;
  projectName: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  category: ItemCategory;
  uom: string;
  reorderLevel: string | null;
  /** Pass 13, 1.3: the level is the site's own, not the item's. */
  siteLevel?: boolean;
  qty: string;
  receivedQty: string;
  issuedQty: string;
  lastMovement: string;
  valuePaise?: number;
  avgCostPaise?: number;
  low: boolean;
}

export interface StockMovement {
  id: string;
  date: string;
  type: 'GRN_IN' | 'ISSUE' | 'WASTAGE' | 'TRANSFER_IN' | 'TRANSFER_OUT' | 'ADJUSTMENT';
  projectId: string;
  projectCode: string;
  itemId: string;
  itemName: string;
  uom: string;
  qty: string;
  unitCostPaise?: number;
  valuePaise?: number;
  sourceType: string;
  sourceId: string | null;
  sourceNo: string | null;
  note: string | null;
  /** An issue to work: the contractor given the material. */
  contractorId?: string | null;
  contractorName?: string | null;
  createdByName: string;
  createdAt: string;
}

// --- query keys ------------------------------------------------------------------------------------

export const ITEMS_KEY = ['items'] as const;
export const itemKey = (id: string) => ['items', id] as const;
export const VENDORS_KEY = ['vendors'] as const;
export const vendorKey = (id: string) => ['vendors', id] as const;
export const VENDOR_ITEMS_KEY = ['vendor-items'] as const;
export const indentKey = (id: string) => ['doc', 'indent', id] as const;
export const INDENT_LISTS_KEY = ['docs', 'indent'] as const;
export const poKey = (id: string) => ['doc', 'purchase_order', id] as const;
export const PO_LISTS_KEY = ['docs', 'purchase_order'] as const;
export const grnKey = (id: string) => ['doc', 'grn', id] as const;
export const GRN_LISTS_KEY = ['docs', 'grn'] as const;
export const STOCK_KEY = ['stock'] as const;

/** "10.000" → "10". */
export const fmtQty = (qty: string) => (qty.includes('.') ? qty.replace(/\.?0+$/, '') : qty);

/** Quantity with its unit, Indian digit grouping. */
export function qtyUnit(qty: string, unit: string): string {
  const n = Number(qty);
  const shown = Number.isFinite(n) ? n.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : fmtQty(qty);
  return `${shown} ${unit}`;
}
