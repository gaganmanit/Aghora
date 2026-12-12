export const ROLES = ["owner", "manager", "accountant", "supervisor"] as const;
export type Role = (typeof ROLES)[number];

/** Which roles hold each permission. */
export const PERMISSIONS = {
  "masters.write": ["owner", "manager", "accountant"],
  "users.manage": ["owner"],
  "vouchers.create": ["owner", "accountant"],
  "bills.create": ["owner", "accountant"],
  "attendance.mark": ["owner", "manager", "supervisor"],
  "wages.create": ["owner", "manager", "accountant"],
  "reports.view": ["owner", "manager", "accountant"],
  "settings.write": ["owner"],
  "periods.lock": ["owner", "accountant"],
  /** Vendors' purchase profile, the item master, vendor-item rates and purchase orders. */
  "purchase.manage": ["owner", "manager", "accountant"],
  /** Record a physical verification visit to a vendor's shop or yard. */
  "vendors.verify": ["owner", "manager"],
  /** Raise a site indent (material requisition). Approval is the workflow's (owner or manager). */
  "indents.create": ["owner", "manager", "supervisor"],
  /** Record a delivery at site (GRN) and material issued to work. */
  "grn.create": ["owner", "manager", "supervisor"],
  "stock.issue": ["owner", "manager", "supervisor"],
  /** Leads, follow-ups and the activity log. */
  "crm.manage": ["owner", "manager", "accountant"],
  /** Draft three-tier quotations (approval is an owner's or a manager's who did not draft it). */
  "quotes.create": ["owner", "manager", "accountant"],
  /** The tier rate card and specification sheets. */
  "rates.manage": ["owner"],
  /** Unit inventory of development projects. */
  "units.manage": ["owner", "manager"],
  /** Pre-bookings, bookings, payment schedules and client receipts. */
  "bookings.manage": ["owner", "manager", "accountant"],
  /** Execute a booking agreement, cancel a booking, approve channel partner commission. */
  "bookings.approve": ["owner", "manager"],
  /** Channel partner register and KYC. */
  "partners.manage": ["owner", "manager", "accountant"],
  /** JV land agreements, tranche schedules and the approvals checklist. */
  "jv.manage": ["owner", "manager"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  if (!Object.hasOwn(PERMISSIONS, permission)) return false;
  const roles: readonly string[] = PERMISSIONS[permission];
  return roles.includes(role);
}

/** Documents that go through the approval workflow (each registers with the API's workflow). */
export const DOC_TYPES = [
  "voucher",
  "purchase_bill",
  "sales_invoice",
  "wage_sheet",
  "indent",
  "purchase_order",
  "grn",
  "vendor_verification",
  "quotation",
  "jv_approval",
  "channel_partner",
] as const;
export type DocType = (typeof DOC_TYPES)[number];

/** The permission that lets a role create (and attach files to) documents of each type. */
export const DOC_CREATE_PERMISSION: Record<DocType, Permission> = {
  voucher: "vouchers.create",
  purchase_bill: "bills.create",
  sales_invoice: "bills.create",
  wage_sheet: "wages.create",
  indent: "indents.create",
  purchase_order: "purchase.manage",
  grn: "grn.create",
  vendor_verification: "vendors.verify",
  quotation: "quotes.create",
  jv_approval: "jv.manage",
  channel_partner: "partners.manage",
};

/** Workflow statuses. "posted" is the approved state: approval posts the document to the ledger. */
export const DOC_STATUSES = ["draft", "submitted", "verified", "posted", "cancelled"] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];

export const ACTIONS = ["submit", "verify", "approve", "reject", "cancel", "discard"] as const;
export type Action = (typeof ACTIONS)[number];

/** What the workflow needs to know about a document to judge an action on it. */
export interface TransitionContext {
  status: DocStatus;
  /** The acting user created the document. */
  isCreator: boolean;
  /** Current role of the document's creator. */
  creatorRole: Role;
  /** Setting `approval.owner_self_approve`: the owner may verify and approve their own documents. */
  ownerSelfApprove: boolean;
  /** Purchase orders: the order total, and setting `po.owner_approval_threshold_paise` (above it only the owner approves). */
  amountPaise?: number;
  ownerApprovalThresholdPaise?: number | null;
  /** Quotations: the deepest discount off the rate card, and setting `sales.manager_discount_limit_bps`. */
  discountBps?: number;
  discountLimitBps?: number | null;
}

type DenyCode = "INVALID_TRANSITION" | "FORBIDDEN" | "SELF_VERIFY" | "SELF_APPROVE" | "OWNER_APPROVAL_REQUIRED";

export type TransitionCheck =
  | { ok: true; to: DocStatus }
  | { ok: false; code: DenyCode; status: 403 | 409; message?: string };

const FROM: Record<Action, readonly DocStatus[]> = {
  submit: ["draft"],
  verify: ["submitted"],
  approve: ["verified"],
  reject: ["submitted", "verified"],
  cancel: ["posted"],
  discard: ["draft"],
};

const TO: Record<Action, DocStatus> = {
  submit: "submitted",
  verify: "verified",
  approve: "posted",
  reject: "draft",
  cancel: "cancelled",
  discard: "cancelled",
};

const deny = (code: DenyCode, message?: string): TransitionCheck => ({
  ok: false,
  code,
  status: code === "INVALID_TRANSITION" ? 409 : 403,
  ...(message ? { message } : {}),
});

function verifyCheck(role: Role, c: TransitionContext): TransitionCheck | null {
  const ownerOnSelf = role === "owner" && c.ownerSelfApprove;
  if (c.isCreator && !ownerOnSelf) return deny("SELF_VERIFY");
  if (role !== "manager" && role !== "owner") return deny("FORBIDDEN");
  // A manager's document goes to the owner.
  if (c.creatorRole === "manager" && role !== "owner") return deny("FORBIDDEN");
  return null;
}

function approveCheck(role: Role, c: TransitionContext): TransitionCheck | null {
  if (role !== "owner") return deny("FORBIDDEN");
  if (c.isCreator && !c.ownerSelfApprove) return deny("SELF_APPROVE");
  return null;
}

/**
 * Maker-checker rules: draft -submit-> submitted -verify-> verified -approve-> posted;
 * reject (submitted/verified -> draft) by whoever could take the pending step; cancel
 * (posted -> cancelled, reversing the posting) by the owner; discard (draft -> cancelled,
 * nothing posted) by the creator or the owner. Submit is the creator's; verify is a manager's or
 * the owner's, never the creator's (SELF_VERIFY), and a manager's document is verified
 * by the owner; approve is the owner's, on their own document only with owner self-approval.
 */
export function checkTransition(role: Role, action: Action, c: TransitionContext): TransitionCheck {
  if (!Object.hasOwn(FROM, action) || !FROM[action].includes(c.status)) return deny("INVALID_TRANSITION");
  let denial: TransitionCheck | null = null;
  switch (action) {
    case "submit":
      denial = c.isCreator ? null : deny("FORBIDDEN");
      break;
    case "verify":
      denial = verifyCheck(role, c);
      break;
    case "approve":
      denial = approveCheck(role, c);
      break;
    case "reject":
      denial = c.status === "submitted" ? verifyCheck(role, c) : approveCheck(role, c);
      break;
    case "cancel":
      denial = role === "owner" ? null : deny("FORBIDDEN");
      break;
    case "discard":
      denial = c.isCreator || role === "owner" ? null : deny("FORBIDDEN");
      break;
  }
  return denial ?? { ok: true, to: TO[action] };
}

/** Whether `role` may take `action` on a document in this context (e.g. to show its button). */
export function canTransition(role: Role, action: Action, c: TransitionContext): boolean {
  return checkTransition(role, action, c).ok;
}

// --- Procurement documents -------------------------------------------------------------------

/**
 * Indent (site requisition): draft -submit-> submitted -approve-> posted ("approved");
 * reject (submitted -> draft) and approve by an owner or manager who did not raise it (the
 * owner may on their own with owner self-approval); cancel (approved -> cancelled, e.g. no
 * longer needed) by an owner or manager; discard by the creator or the owner.
 */
function checkIndent(role: Role, action: Action, c: TransitionContext): TransitionCheck {
  const from: Partial<Record<Action, readonly DocStatus[]>> = {
    submit: ["draft"],
    approve: ["submitted"],
    reject: ["submitted"],
    cancel: ["posted"],
    discard: ["draft"],
  };
  if (!from[action]?.includes(c.status)) return deny("INVALID_TRANSITION");
  const approver = role === "owner" || role === "manager";
  switch (action) {
    case "submit":
      return c.isCreator ? { ok: true, to: "submitted" } : deny("FORBIDDEN");
    case "approve":
    case "reject":
      if (!approver) return deny("FORBIDDEN");
      if (c.isCreator && !(role === "owner" && c.ownerSelfApprove)) return deny("SELF_APPROVE");
      return { ok: true, to: action === "approve" ? "posted" : "draft" };
    case "cancel":
      return approver ? { ok: true, to: "cancelled" } : deny("FORBIDDEN");
    case "discard":
      return c.isCreator || role === "owner" ? { ok: true, to: "cancelled" } : deny("FORBIDDEN");
    default:
      return deny("INVALID_TRANSITION");
  }
}

/**
 * Purchase order: the usual maker-checker steps (submit by its maker; verify by a manager or
 * the owner, never the maker, a manager's order by the owner), then approve (= issue) by the
 * owner, or by a manager who did not make it when the total is within setting
 * `po.owner_approval_threshold_paise` (OWNER_APPROVAL_REQUIRED above it, or when no limit is set). Cancel (posted ->
 * cancelled, only while nothing is received: checked by the API) by an owner or manager.
 */
function checkPurchaseOrder(role: Role, action: Action, c: TransitionContext): TransitionCheck {
  if (action !== "approve" && action !== "cancel" && !(action === "reject" && c.status === "verified")) {
    return checkTransition(role, action, c);
  }
  if (action === "cancel") {
    if (c.status !== "posted") return deny("INVALID_TRANSITION");
    return role === "owner" || role === "manager" ? { ok: true, to: "cancelled" } : deny("FORBIDDEN");
  }
  if (c.status !== "verified") return deny("INVALID_TRANSITION");
  const to: DocStatus = action === "approve" ? "posted" : "draft";
  if (role === "owner") return c.isCreator && !c.ownerSelfApprove ? deny("SELF_APPROVE") : { ok: true, to };
  if (role !== "manager") return deny("FORBIDDEN");
  if (c.isCreator) return deny("SELF_APPROVE");
  // No limit set (null): every order goes to the owner.
  const limit = c.ownerApprovalThresholdPaise;
  if (limit === null || limit === undefined || c.amountPaise === undefined || c.amountPaise > limit) {
    return deny("OWNER_APPROVAL_REQUIRED", "Purchase orders above the approval limit need the owner's approval");
  }
  return { ok: true, to };
}

/**
 * Quotation: submit by its maker; approve (= cleared to send) or reject by an owner or manager
 * who did not draft it (the owner on their own with owner self-approval). A discount off the
 * rate card deeper than setting `sales.manager_discount_limit_bps` needs the owner
 * (OWNER_APPROVAL_REQUIRED; no limit set: every discounted quote goes to the owner). Withdraw
 * (cancel, posted -> cancelled) by an owner or manager; discard by the maker or the owner.
 */
function checkQuotation(role: Role, action: Action, c: TransitionContext): TransitionCheck {
  if (action === "approve" || action === "reject") {
    if (c.status !== "submitted") return deny("INVALID_TRANSITION");
    if (role !== "owner" && role !== "manager") return deny("FORBIDDEN");
    if (c.isCreator && !(role === "owner" && c.ownerSelfApprove)) return deny("SELF_APPROVE");
    const to: DocStatus = action === "approve" ? "posted" : "draft";
    if (role === "owner" || action === "reject") return { ok: true, to };
    const discount = c.discountBps ?? 0;
    const limit = c.discountLimitBps;
    if (discount > 0 && (limit === null || limit === undefined || discount > limit)) {
      return deny("OWNER_APPROVAL_REQUIRED", "The discount is above the managers' limit, so the owner must approve this quotation");
    }
    return { ok: true, to };
  }
  return checkIndent(role, action, c);
}

/**
 * JV approval (due-diligence checklist item): the items are created with the agreement, so any
 * owner or manager submits one for sign-off once its documents are attached; then the dual
 * sign-off of the master prompt: verify (manager's sign-off; the owner when acting for one) and
 * approve (the owner's sign-off). Reject sends it back; cancel (revoke a sign-off) is the
 * owner's. Items are never discarded.
 */
function checkJvApproval(role: Role, action: Action, c: TransitionContext): TransitionCheck {
  if (action === "submit") {
    if (c.status !== "draft") return deny("INVALID_TRANSITION");
    return role === "owner" || role === "manager" ? { ok: true, to: "submitted" } : deny("FORBIDDEN");
  }
  if (action === "discard") return deny("INVALID_TRANSITION");
  return checkTransition(role, action, { ...c, isCreator: false, creatorRole: "accountant" });
}

/** GRNs and vendor verifications are recorded by their own routes; the workflow only discards their drafts. */
function checkDraftOnly(role: Role, action: Action, c: TransitionContext): TransitionCheck {
  if (action !== "discard" || c.status !== "draft") return deny("INVALID_TRANSITION");
  return c.isCreator || role === "owner" ? { ok: true, to: "cancelled" } : deny("FORBIDDEN");
}

/** The workflow rules of a document type (vouchers, bills, invoices and wage sheets share `checkTransition`). */
export function checkDocTransition(docType: DocType, role: Role, action: Action, c: TransitionContext): TransitionCheck {
  switch (docType) {
    case "indent":
      return checkIndent(role, action, c);
    case "purchase_order":
      return checkPurchaseOrder(role, action, c);
    case "quotation":
      return checkQuotation(role, action, c);
    case "jv_approval":
      return checkJvApproval(role, action, c);
    case "grn":
    case "vendor_verification":
    case "channel_partner":
      return checkDraftOnly(role, action, c);
    default:
      return checkTransition(role, action, c);
  }
}

export function canDocTransition(docType: DocType, role: Role, action: Action, c: TransitionContext): boolean {
  return checkDocTransition(docType, role, action, c).ok;
}

/** The step a document waiting in `status` needs next (for the approval inbox), if any. */
export function pendingAction(docType: DocType, status: DocStatus): Action | undefined {
  if (docType === "grn" || docType === "vendor_verification" || docType === "channel_partner") return undefined;
  if (docType === "indent" || docType === "quotation") return status === "submitted" ? "approve" : undefined;
  return status === "submitted" ? "verify" : status === "verified" ? "approve" : undefined;
}
