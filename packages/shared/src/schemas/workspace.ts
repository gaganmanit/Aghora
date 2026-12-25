import { z } from "zod";
import { ROLES, type Role } from "../permissions";
import { dateSchema } from "./accounting";

const uuid = z.string().uuid();
const paise = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

// --- document management (M12) -----------------------------------------------------------------

/** Top-level folders of the document store. */
export const DMS_CATEGORIES = ["project", "jv_land", "client", "vendor", "contractor", "statutory", "company"] as const;
export type DmsCategory = (typeof DMS_CATEGORIES)[number];

export const DMS_CATEGORY_LABEL: Record<DmsCategory, string> = {
  project: "Projects",
  jv_land: "JV land",
  client: "Clients",
  vendor: "Vendors",
  contractor: "Contractors",
  statutory: "Statutory & GST",
  company: "Company",
};

/** Party type behind each party category. */
export const DMS_PARTY_CATEGORY: Partial<Record<DmsCategory, "client" | "vendor" | "contractor">> = {
  client: "client",
  vendor: "vendor",
  contractor: "contractor",
};

/** Suggested sub-folders per category (users may type their own). */
export const DMS_FOLDER_SUGGESTIONS: Record<DmsCategory, string[]> = {
  project: ["Drawings", "Approvals & NOC", "RERA", "Contracts", "Site photos", "Insurance", "Warranties", "Handover"],
  jv_land: ["Title deeds", "JV agreement", "Approvals", "Survey & maps", "Tranche receipts"],
  client: ["KYC", "Agreements", "Correspondence"],
  vendor: ["KYC & GST", "Rate contracts", "Verification", "Correspondence"],
  contractor: ["KYC", "Work orders", "Insurance", "Labour licence"],
  statutory: ["GST registration", "GST returns", "TDS", "PAN & incorporation", "Licences"],
  company: ["Partnership deed", "Bank", "Insurance", "Policies"],
};

const tag = z.string().trim().min(1).max(40);
const rolesList = z.array(z.enum(ROLES)).max(4);

const dmsFields = {
  title: z.string().trim().min(1).max(200),
  category: z.enum(DMS_CATEGORIES),
  projectId: uuid.nullish(),
  partyId: uuid.nullish(),
  folder: z.string().trim().min(1).max(80).nullish(),
  description: z.string().trim().max(1000).nullish(),
  tags: z.array(tag).max(15).default([]),
  expiryDate: dateSchema.nullish(),
  /** Roles that may open the document; the owner always may. Empty: office roles (owner, manager, accountant). */
  allowedRoles: rolesList.default([]),
};

function dmsRules(d: { category?: DmsCategory; projectId?: string | null; partyId?: string | null }, ctx: z.RefinementCtx) {
  if (d.category === "project" && !d.projectId) ctx.addIssue({ code: "custom", path: ["projectId"], message: "Choose the project" });
  if (d.category && d.category in DMS_PARTY_CATEGORY && !d.partyId) ctx.addIssue({ code: "custom", path: ["partyId"], message: "Choose the party" });
}

export const dmsDocumentCreateSchema = z.object(dmsFields).strict().superRefine(dmsRules);
export type DmsDocumentCreate = z.infer<typeof dmsDocumentCreateSchema>;

export const dmsDocumentPatchSchema = z
  .object({
    title: dmsFields.title,
    folder: dmsFields.folder,
    description: dmsFields.description,
    tags: z.array(tag).max(15),
    expiryDate: dmsFields.expiryDate,
    allowedRoles: rolesList,
    archived: z.boolean(),
    /** Pass 8, 4.5: notify the site of each new version (project documents; owner or manager). */
    sendToSite: z.boolean(),
  })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type DmsDocumentPatch = z.infer<typeof dmsDocumentPatchSchema>;

/** Days before expiry when the first alert goes out (a second at 7 days, a third on expiry). */
export const DMS_EXPIRY_ALERT_DAYS = [30, 7, 0] as const;

// --- escalation matrix --------------------------------------------------------------------------

/** What an escalation rule watches. Other modules register more sources with the API's escalation registry. */
export const ESCALATION_SOURCES = ["approval_pending", "document_expiry", "gst_mismatch", "bank_unreconciled"] as const;
export type EscalationSource = (typeof ESCALATION_SOURCES)[number];

export const ESCALATION_SOURCE_LABEL: Record<string, string> = {
  approval_pending: "Document awaiting approval",
  document_expiry: "Document expiring or expired",
  gst_mismatch: "GSTR-2B mismatch not resolved",
  bank_unreconciled: "Bank statement line not reconciled",
};

export const escalationRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    /** A registered source (built-in ones above, or one another module registered). */
    source: z.string().trim().min(1).max(60).regex(/^[a-z0-9_]+$/),
    /** Optional narrowing understood by the source, e.g. a document type for approval_pending. */
    condition: z.string().trim().max(60).nullish(),
    /** Hours after the item became pending when each level is alerted (rising). */
    level1Hours: z.number().int().min(0).max(24 * 365),
    level2Hours: z.number().int().min(0).max(24 * 365),
    level3Hours: z.number().int().min(0).max(24 * 365),
    level1Role: z.enum(ROLES),
    level2Role: z.enum(ROLES),
    level3Role: z.enum(ROLES),
    active: z.boolean().default(true),
  })
  .strict()
  .refine((r) => r.level1Hours <= r.level2Hours && r.level2Hours <= r.level3Hours, {
    message: "Each level comes after the one before it",
    path: ["level2Hours"],
  });
export type EscalationRuleInput = z.infer<typeof escalationRuleSchema>;

// --- budgets ------------------------------------------------------------------------------------

export const BUDGET_HEADS = ["material", "labour", "subcontract", "assets", "wastage", "other"] as const;
export type BudgetHead = (typeof BUDGET_HEADS)[number];
export const BUDGET_HEAD_LABEL: Record<BudgetHead, string> = {
  material: "Material",
  labour: "Labour",
  subcontract: "Sub-contract",
  assets: "Assets & tools",
  wastage: "Wastage",
  other: "Other site costs",
};

export const projectBudgetSchema = z
  .object({
    lines: z
      .array(z.object({ head: z.enum(BUDGET_HEADS), amountPaise: paise }).strict())
      .max(BUDGET_HEADS.length)
      .refine((l) => new Set(l.map((x) => x.head)).size === l.length, "Each head once"),
    note: z.string().trim().max(300).nullish(),
  })
  .strict();

/**
 * Pass 8, 4.7: how a quotation's cost splits across the budget heads, in basis points adding up
 * to 10,000 (100%). Heads left out get nothing.
 */
export const budgetSplitSchema = z
  .object(Object.fromEntries(BUDGET_HEADS.map((h) => [h, z.number().int().min(0).max(10000).optional()])) as Record<BudgetHead, z.ZodOptional<z.ZodNumber>>)
  .strict()
  .refine((s) => Object.values(s).reduce<number>((t, n) => t + (n ?? 0), 0) === 10000, "The split must add up to 100%");
export type BudgetSplit = z.infer<typeof budgetSplitSchema>;
export const budgetFromQuotationSchema = z.object({ replace: z.boolean().optional() }).strict();

// --- dashboard design ---------------------------------------------------------------------------

export const dashboardDesignSchema = z.object({ designId: z.string().trim().min(1).max(60).regex(/^[a-z0-9-]+$/) }).strict();

// --- Pass 9, 4.8: a default dashboard per role --------------------------------------------------

const ALL_ROLES: readonly Role[] = ROLES;
const OFFICE_ROLES: readonly Role[] = ["owner", "manager", "accountant"];

/**
 * The roles each dashboard design serves, mirrored from the web registry so the API can check a
 * choice. A design id not listed here (one from a newer build) is open to everyone and shows as
 * Classic where the build does not know it.
 */
export const DESIGN_ROLES: Readonly<Record<string, readonly Role[]>> = {
  classic: ALL_ROLES,
  "procurement-control": ALL_ROLES,
  "project-performance": OFFICE_ROLES,
  "sales-follow-up": OFFICE_ROLES,
  "site-quality-handover": ALL_ROLES,
  "supplier-review": OFFICE_ROLES,
  "site-day": ALL_ROLES,
  "month-close": OFFICE_ROLES,
  collections: OFFICE_ROLES,
  // Pass 10, 4.11: design 10, for the office (the read returns 403 to a supervisor).
  "handover-readiness": OFFICE_ROLES,
  // Pass 11, 4.13: design 11, for every role (a supervisor sees only his first day).
  "getting-started": ALL_ROLES,
  // Pass 12, 4.9: design 12, for every role (a supervisor gets his own jobs, with no money).
  "works-jobs": ALL_ROLES,
};

/** Whether `role` may use the design (an unknown id: yes). */
export const designServesRole = (designId: string, role: Role): boolean => DESIGN_ROLES[designId]?.includes(role) ?? true;

const designIdSchema = dashboardDesignSchema.shape.designId;
/** `dashboard.role_defaults`: the design each role starts on, when the user has not chosen one. */
export const dashboardRoleDefaultsSchema = z.object(Object.fromEntries(ROLES.map((r) => [r, designIdSchema.optional()])) as Record<Role, z.ZodOptional<typeof designIdSchema>>).strict();
export type DashboardRoleDefaults = z.infer<typeof dashboardRoleDefaultsSchema>;
/** `PUT /api/dashboard/design/role-default`; `designId: null` clears the role's default. */
export const dashboardRoleDefaultSchema = z.object({ role: z.enum(ROLES), designId: designIdSchema.nullable() }).strict();
