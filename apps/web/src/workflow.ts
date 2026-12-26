import { ACTIONS, canDocTransition, type Action, type DocStatus, type DocType, type Role, type TransitionContext } from '@aghora/shared';

/** API collection of each workflow document type; actions are POST `{path}/{id}/{action}`. */
export const DOC_API_PATH: Record<DocType, string> = {
  voucher: '/api/vouchers',
  purchase_bill: '/api/purchase-bills',
  sales_invoice: '/api/sales-invoices',
  wage_sheet: '/api/wage-sheets',
  indent: '/api/indents',
  purchase_order: '/api/purchase-orders',
  grn: '/api/grns',
  vendor_verification: '/api/vendor-verifications',
  work_order: '/api/work-orders',
  measurement: '/api/measurements',
  ra_bill: '/api/ra-bills',
  dpr: '/api/dpr',
  attendance_day: '/api/attendance-days',
  stock_audit: '/api/stock-audits',
  stock_transfer: '/api/stock-transfers',
  wastage: '/api/wastage',
  asset_verification: '/api/asset-verifications',
  asset_writeoff: '/api/asset-writeoffs',
  qa_inspection: '/api/qa-inspections',
  snag: '/api/snags',
  rectification: '/api/rectifications',
  handover: '/api/handovers',
  dlp_ticket: '/api/dlp-tickets',
  warranty: '/api/warranties',
  quotation: '/api/quotations',
  jv_approval: '/api/jv/approvals',
  channel_partner: '/api/channel-partners',
  debit_note: '/api/debit-notes',
  sales_credit_note: '/api/sales-credit-notes',
  wo_variation: '/api/wo-variations',
  site_cash: '/api/site-cash',
  lead: '/api/leads',
  opening_balance: '/api/opening-balances',
  job_measurement: '/api/job-measurements',
  hire_meter_log: '/api/equipment-hires',
};

export const DOC_LABEL: Record<DocType, string> = {
  voucher: 'Voucher',
  purchase_bill: 'Purchase bill',
  sales_invoice: 'Sales invoice',
  wage_sheet: 'Wage sheet',
  indent: 'Indent',
  purchase_order: 'Purchase order',
  grn: 'Delivery (GRN)',
  vendor_verification: 'Vendor visit',
  work_order: 'Work order',
  measurement: 'Measurement',
  ra_bill: 'RA bill',
  dpr: 'Daily report',
  attendance_day: 'Attendance day',
  stock_audit: 'Stock audit',
  stock_transfer: 'Stock transfer',
  wastage: 'Wastage',
  asset_verification: 'Asset check-in',
  asset_writeoff: 'Asset write-off',
  qa_inspection: 'Quality inspection',
  snag: 'Snag',
  rectification: 'Fix',
  handover: 'Handover',
  dlp_ticket: 'Defect ticket',
  warranty: 'Warranty',
  quotation: 'Quotation',
  jv_approval: 'JV approval',
  channel_partner: 'Channel partner',
  debit_note: 'Debit note',
  sales_credit_note: 'Credit note',
  wo_variation: 'Work order variation',
  site_cash: 'Site cash',
  lead: 'Lead',
  opening_balance: 'Opening balances',
  job_measurement: 'Client measurement',
  hire_meter_log: 'Hire meter reading',
};

/** Screen that shows one document of each type (a route with an `$id` param). */
export const DOC_DETAIL_ROUTE: Record<DocType, string> = {
  voucher: '/vouchers/$id',
  purchase_bill: '/bills/$id',
  sales_invoice: '/invoices/$id',
  wage_sheet: '/labour/wage-sheets/$id',
  indent: '/indents/$id',
  purchase_order: '/purchase-orders/$id',
  grn: '/deliveries/$id',
  vendor_verification: '/vendors',
  work_order: '/work-orders/$id',
  measurement: '/measurements/$id',
  ra_bill: '/ra-bills/$id',
  dpr: '/dpr/$id',
  attendance_day: '/labour',
  stock_audit: '/stock-control/audits/$id',
  stock_transfer: '/stock-control/transfers/$id',
  wastage: '/stock-control/wastage/$id',
  asset_verification: '/assets',
  asset_writeoff: '/assets/write-offs/$id',
  qa_inspection: '/quality/$id',
  snag: '/snags/$id',
  rectification: '/snags/fixes/$id',
  handover: '/handover/$id',
  dlp_ticket: '/handover/tickets/$id',
  warranty: '/handover/warranties',
  quotation: '/quotations/$id',
  jv_approval: '/jv/approvals/$id',
  channel_partner: '/channel-partners/$id',
  debit_note: '/debit-notes/$id',
  sales_credit_note: '/credit-notes/$id',
  wo_variation: '/wo-variations/$id',
  site_cash: '/site-cash/$id',
  lead: '/leads/$id',
  opening_balance: '/opening-balances',
  job_measurement: '/job-measurements/$id',
  hire_meter_log: '/assets/hired',
};

export const ACTION_LABEL: Record<Action, string> = {
  submit: 'Submit',
  verify: 'Verify',
  approve: 'Approve',
  reject: 'Reject',
  cancel: 'Cancel and reverse',
  discard: 'Discard',
};

export const actionUrl = (docType: DocType, id: string, action: Action) => `${DOC_API_PATH[docType]}/${id}/${action}`;

/** A document's attachment as the API lists it. */
export interface Attachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  uploadedBy: string;
  at: string;
}

/** One workflow step from a document's history. Actor name and role come to office roles only. */
export interface HistoryStep {
  action: Action;
  fromStatus: DocStatus;
  toStatus: DocStatus;
  actorId: string;
  actorName?: string | null;
  actorRole?: Role | null;
  comment: string | null;
  at: string;
}

/** Who created a document; the API sends the name and role to office roles only. */
export interface DocCreator {
  createdBy: string;
  createdByName?: string | null;
  createdByRole?: Role | null;
}

export interface ActionContext {
  /** Rules differ by type (indents skip verify; purchase orders have an approval limit). */
  docType?: DocType;
  role: Role;
  userId: string;
  status: DocStatus;
  createdBy: string;
  /** The creator's role, from the document (`createdByRole`); unknown on inbox items. */
  creatorRole?: Role;
  ownerSelfApprove: boolean;
  /** The server's approval inbox lists this document for the user. */
  awaitingMe: boolean;
  /** Purchase orders: the total and setting `po.owner_approval_threshold_paise`. */
  amountPaise?: number;
  ownerApprovalThresholdPaise?: number | null;
  /** Extra facts a type's rules judge by (a quotation's discount and the managers' limit). */
  rules?: Partial<TransitionContext>;
}

const PENDING_STEPS: readonly Action[] = ['verify', 'approve', 'reject'];

/**
 * Workflow actions the user may take on a document, judged with the shared maker-checker
 * rules (`canTransition`). Document details carry the creator's role. Inbox items do not:
 * there verify/approve/reject are offered only because the server's inbox lists the
 * document for the user (it applies the full rules, and for a manager lists only
 * documents whose creator is not a manager, which "accountant" stands in for here).
 */
export function allowedActions(c: ActionContext): Action[] {
  const isCreator = c.createdBy === c.userId;
  const creatorRole = isCreator ? c.role : c.creatorRole;
  return ACTIONS.filter((action) => {
    if (creatorRole === undefined && PENDING_STEPS.includes(action) && !c.awaitingMe) return false;
    return canDocTransition(c.docType ?? 'voucher', c.role, action, {
      status: c.status,
      isCreator,
      creatorRole: creatorRole ?? 'accountant',
      ownerSelfApprove: c.ownerSelfApprove,
      amountPaise: c.amountPaise,
      ownerApprovalThresholdPaise: c.ownerApprovalThresholdPaise,
      ...c.rules,
    });
  });
}

/** Today's date in India (IST, UTC+5:30) as YYYY-MM-DD. */
export function todayIst(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** A timestamp shown in IST, e.g. "11 Dec 2026, 2:30 pm". */
export function formatIstDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
}

/** A YYYY-MM-DD date moved by `days` calendar days. */
export function shiftDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Sign-offs that carry no money (quality checks, fixes, handovers, daily reports, JV land
 * approvals, indents) show no amount; nor does a zero (a transfer is valued on approval).
 */
const NO_AMOUNT_DOCS = new Set<DocType>(['qa_inspection', 'rectification', 'handover', 'dpr', 'jv_approval', 'indent']);
export const showsAmount = (docType: DocType, amountPaise: number): boolean => !NO_AMOUNT_DOCS.has(docType) && amountPaise !== 0;
