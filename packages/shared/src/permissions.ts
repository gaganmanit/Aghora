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
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  if (!Object.hasOwn(PERMISSIONS, permission)) return false;
  const roles: readonly string[] = PERMISSIONS[permission];
  return roles.includes(role);
}

/** Documents that go through the approval workflow (each registers with the API's workflow). */
export const DOC_TYPES = ["voucher", "purchase_bill", "sales_invoice", "wage_sheet"] as const;
export type DocType = (typeof DOC_TYPES)[number];

/** The permission that lets a role create (and attach files to) documents of each type. */
export const DOC_CREATE_PERMISSION: Record<DocType, Permission> = {
  voucher: "vouchers.create",
  purchase_bill: "bills.create",
  sales_invoice: "bills.create",
  wage_sheet: "wages.create",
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
}

export type TransitionCheck =
  | { ok: true; to: DocStatus }
  | { ok: false; code: "INVALID_TRANSITION" | "FORBIDDEN" | "SELF_VERIFY" | "SELF_APPROVE"; status: 403 | 409 };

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

const deny = (code: "INVALID_TRANSITION" | "FORBIDDEN" | "SELF_VERIFY" | "SELF_APPROVE"): TransitionCheck => ({
  ok: false,
  code,
  status: code === "INVALID_TRANSITION" ? 409 : 403,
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
