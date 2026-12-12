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
  /** Contractor profiles, rate cards and work-order drafts. Approval is the workflow's (owner). */
  "contracts.manage": ["owner", "manager", "accountant"],
  /** Record measurements in the measurement book (verification is an owner's or manager's). */
  "mb.record": ["owner", "manager", "supervisor"],
  /** Build RA bills from verified measurements. */
  "ra_bills.create": ["owner", "manager", "accountant"],
  /** Write the daily progress report of a site (review is an owner's or manager's). */
  "dpr.create": ["owner", "manager", "supervisor"],
  /** Material norms (consumption per unit of work) used by the daily alignment. */
  "norms.manage": ["owner", "manager"],
  /** A project's task list that attendance is tagged to. */
  "tasks.manage": ["owner", "manager", "supervisor"],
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
  "work_order",
  "measurement",
  "ra_bill",
  "dpr",
  "attendance_day",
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
  work_order: "contracts.manage",
  measurement: "mb.record",
  ra_bill: "ra_bills.create",
  dpr: "dpr.create",
  attendance_day: "attendance.mark",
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

/** GRNs and vendor verifications are recorded by their own routes; the workflow only discards their drafts. */
function checkDraftOnly(role: Role, action: Action, c: TransitionContext): TransitionCheck {
  if (action !== "discard" || c.status !== "draft") return deny("INVALID_TRANSITION");
  return c.isCreator || role === "owner" ? { ok: true, to: "cancelled" } : deny("FORBIDDEN");
}

/** The workflow rules of a document type (vouchers, bills, invoices and wage sheets share `checkTransition`). */
export function checkDocTransition(docType: DocType, role: Role, action: Action, c: TransitionContext): TransitionCheck {
  switch (docType) {
    case "indent":
    case "measurement":
    case "dpr":
      // One check by an owner or manager who did not make it: verify-and-lock (measurement), review (DPR).
      return checkIndent(role, action, c);
    case "attendance_day":
      // Not a workflow document: it only holds the day's group photo.
      return deny("INVALID_TRANSITION");
    case "purchase_order":
      return checkPurchaseOrder(role, action, c);
    case "grn":
    case "vendor_verification":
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
  if (docType === "grn" || docType === "vendor_verification" || docType === "attendance_day") return undefined;
  if (docType === "indent" || docType === "measurement" || docType === "dpr") return status === "submitted" ? "approve" : undefined;
  return status === "submitted" ? "verify" : status === "verified" ? "approve" : undefined;
}
