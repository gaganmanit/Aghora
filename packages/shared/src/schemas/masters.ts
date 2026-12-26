import { z } from "zod";
import { dateSchema } from "./accounting";
import { gstItcOpeningSchema } from "../gstCredit";
import { tdsSectionsSchema } from "./bills";
import { paymentStagesSchema } from "./stages";
import { budgetSplitSchema, dashboardRoleDefaultsSchema } from "./workspace";
import { ERROR_MESSAGES } from "../messages";
import { panOfGstin } from "../gstin";
import { advanceTaxEstimateSchema, GST_FILING_FREQUENCIES, qrmpDaysSchema } from "../compliance";
import { tanSchema } from "./companyTax";
import { curingDaysSettingSchema, propsOutDaysSettingSchema } from "./quality";

export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
/** Udyam registration number of a micro, small or medium enterprise, e.g. UDYAM-MP-12-0012345. */
export const UDYAM_RE = /^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/;
export const MSME_TYPES = ["micro", "small", "medium"] as const;
export type MsmeType = (typeof MSME_TYPES)[number];
export const MSME_TYPE_LABEL: Record<MsmeType, string> = { micro: "Micro", small: "Small", medium: "Medium" };
/** Section 43B(h): a purchase from a micro or small supplier paid late is deductible only when paid. */
export const MSME_NOTE = "Section 43B(h) covers micro and small suppliers. CA to confirm.";

/**
 * Last day to pay a micro or small supplier's bill: the agreed credit days, at most 45, or 15
 * days when no credit was agreed (MSMED Act, section 15).
 */
export function msmeDueDate(billDate: string, creditDays: number | null): string {
  const d = new Date(`${billDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.min(creditDays ?? 15, 45));
  return d.toISOString().slice(0, 10);
}

export const PROJECT_TYPES = ["turnkey", "development"] as const;
export const PROJECT_STATUSES = ["active", "closed"] as const;
/**
 * Pass 13, 2.7 (research J1): how GST works on a project's sales. works_with_credit: works contract
 * with input credit (a turnkey or works project left empty reads as this); residential_no_credit:
 * flats or houses at the unit rate (`sales.unit_gst_bps`) without input credit; land_sale: bare
 * land on a bill of supply with no GST, development charges billed apart with GST. CA to confirm.
 */
export const GST_SCHEMES = ["works_with_credit", "residential_no_credit", "land_sale"] as const;
export type GstScheme = (typeof GST_SCHEMES)[number];
export const GST_SCHEME_LABEL: Record<GstScheme, string> = {
  works_with_credit: "Works contract, with input credit",
  residential_no_credit: "Flats or houses, without input credit",
  land_sale: "Sale of land: bill of supply, no GST",
};
/** A project's scheme as read: a turnkey project left empty is works_with_credit; a development project left empty has none (today's rules). */
export function gstSchemeOf(p: { type: (typeof PROJECT_TYPES)[number]; gstScheme?: GstScheme | null }): GstScheme | null {
  return p.gstScheme ?? (p.type === "turnkey" ? "works_with_credit" : null);
}
export const PARTY_TYPES = ["client", "vendor", "contractor", "labour", "partner"] as const;

/** Pass 8, 4.2: a labourer's skill, as the minimum wage notification groups them. */
export const LABOUR_SKILLS = ["unskilled", "semi_skilled", "skilled", "highly_skilled"] as const;
export type LabourSkill = (typeof LABOUR_SKILLS)[number];
export const LABOUR_SKILL_LABEL: Record<LabourSkill, string> = {
  unskilled: "Unskilled",
  semi_skilled: "Semi-skilled",
  skilled: "Skilled",
  highly_skilled: "Highly skilled",
};
/** Minimum daily wage per skill (paise; null: not entered), as notified from `asFrom`. */
export const minDailyWageSchema = z
  .object({
    asFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-10-01").nullable(),
    unskilled: z.number().int().min(0).nullable(),
    semi_skilled: z.number().int().min(0).nullable(),
    skilled: z.number().int().min(0).nullable(),
    highly_skilled: z.number().int().min(0).nullable(),
  })
  .strict();
export type MinDailyWage = z.infer<typeof minDailyWageSchema>;
export const MIN_WAGE_NOTE = "As notified by the Madhya Pradesh government. CA or labour office to confirm the current rates.";
export type PartyType = (typeof PARTY_TYPES)[number];

const upper = (v: unknown) => (typeof v === "string" ? v.trim().toUpperCase() : v);
const stateCode = z.string().regex(/^[0-9]{2}$/, "State code must be 2 digits");
const text = (max: number) => z.string().trim().min(1).max(max);

export const gstinSchema = z.preprocess(upper, z.string().regex(GSTIN_RE, "Invalid GSTIN"));
export const panSchema = z.preprocess(upper, z.string().regex(PAN_RE, "Invalid PAN"));

export const bankSchema = z
  .object({
    accountName: text(100).optional(),
    accountNo: text(30),
    ifsc: z.preprocess(upper, z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Invalid IFSC")),
    bankName: text(100).optional(),
  })
  .strict();

/** Pass 13, 1.7 (0166): the language a party's WhatsApp texts go out in. */
export const PARTY_LANGUAGES = ["en", "hi"] as const;
export type PartyLanguage = (typeof PARTY_LANGUAGES)[number];

const partyFields = {
  name: text(150),
  gstin: gstinSchema.nullish(),
  pan: panSchema.nullish(),
  stateCode: stateCode.nullish(),
  phone: z.string().trim().regex(/^\+?\d{10,15}$/, "Phone must be 10 to 15 digits").nullish(),
  address: text(500).nullish(),
  bank: bankSchema.nullish(),
  trade: text(80).nullish(),
  /** Vendors: name over the shop, when it differs from the legal name. */
  tradeName: text(150).nullish(),
  /** Vendors: days of credit allowed on bills. */
  creditDays: z.number().int().min(0).max(365).nullish(),
  /** Suppliers registered under Udyam: micro, small or medium, and the registration number. */
  msmeType: z.enum(MSME_TYPES).nullish(),
  udyamNo: z.preprocess(upper, z.string().regex(UDYAM_RE, "Udyam number looks like UDYAM-MP-12-0012345")).nullish(),
  dailyRatePaise: z.number().int().nullish(),
  /** Labour only: the skill the minimum wage is checked against (Pass 8, 4.2). */
  skill: z.enum(LABOUR_SKILLS).nullish(),
  profitShareBps: z.number().int().min(0).max(10000).nullish(),
  /** Pass 13, 1.7: English unless set to Hindi. */
  language: z.enum(PARTY_LANGUAGES).optional(),
  active: z.boolean().optional(),
};

/**
 * Cross-field rules shared by create and (merged) patch. Also derives `stateCode`
 * from the GSTIN when only the GSTIN is given.
 */
function partyRules<T extends { type: PartyType; gstin?: string | null; pan?: string | null; stateCode?: string | null; dailyRatePaise?: number | null; profitShareBps?: number | null }>(
  p: T,
  ctx: z.RefinementCtx,
  opts: { panAgainstGstin?: boolean } = {},
): void {
  if (p.gstin && p.stateCode && p.gstin.slice(0, 2) !== p.stateCode) {
    ctx.addIssue({ code: "custom", path: ["gstin"], message: "GSTIN state does not match state code" });
  }
  // Pass 9, 1.8: the PAN is part of the GSTIN, so the two must agree.
  if (opts.panAgainstGstin !== false && p.gstin && p.pan && GSTIN_RE.test(p.gstin) && p.pan !== panOfGstin(p.gstin)) {
    ctx.addIssue({ code: "custom", path: ["pan"], message: ERROR_MESSAGES.GSTIN_PAN_MISMATCH(panOfGstin(p.gstin)), params: { code: "GSTIN_PAN_MISMATCH" } });
  }
  if (p.type === "labour" && !(p.dailyRatePaise != null && p.dailyRatePaise > 0)) {
    ctx.addIssue({ code: "custom", path: ["dailyRatePaise"], message: "Labour needs a daily rate above zero" });
  }
  if (p.type === "partner" && p.profitShareBps == null) {
    ctx.addIssue({ code: "custom", path: ["profitShareBps"], message: "Partner needs a profit share" });
  }
}

function deriveState<T extends { gstin?: string | null; pan?: string | null; stateCode?: string | null }>(p: T): T {
  const withState = p.gstin && !p.stateCode ? { ...p, stateCode: p.gstin.slice(0, 2) } : p;
  // Pass 9, 1.8: with only the GSTIN given, the PAN is read from it.
  return withState.gstin && !withState.pan ? { ...withState, pan: panOfGstin(withState.gstin) } : withState;
}

export const partyCreateSchema = z
  .object({
    type: z.enum(PARTY_TYPES),
    ...partyFields,
    /** Create even though a party with the same GSTIN or PAN exists (after PARTY_POSSIBLE_DUPLICATE). */
    confirmDuplicate: z.boolean().optional(),
  })
  .strict()
  .superRefine(partyRules)
  .transform(deriveState);
export type PartyCreate = z.infer<typeof partyCreateSchema>;

/**
 * Review I-3: the merged party of an edit that leaves the PAN and the GSTIN as they are. Every rule
 * of `partyCreateSchema` holds except PAN-against-GSTIN, so a party saved before that rule can still
 * be edited or deactivated. An edit that changes the PAN or the GSTIN uses `partyCreateSchema`.
 */
export const partyEditSchema = z
  .object({
    type: z.enum(PARTY_TYPES),
    ...partyFields,
    confirmDuplicate: z.boolean().optional(),
  })
  .strict()
  .superRefine((p, ctx) => partyRules(p, ctx, { panAgainstGstin: false }))
  .transform(deriveState);

/** Review I-3: the GSTIN's own PAN when a saved party's PAN is a different one, else null. */
export function gstinPanMismatch(p: { gstin?: string | null; pan?: string | null }): string | null {
  const gstin = p.gstin?.trim().toUpperCase();
  const pan = p.pan?.trim().toUpperCase();
  if (!gstin || !pan || !GSTIN_RE.test(gstin)) return null;
  return pan === panOfGstin(gstin) ? null : panOfGstin(gstin);
}

/** Patch fields only; the server merges them onto the stored party and re-validates with partyCreateSchema. Type cannot change. */
export const partyPatchSchema = z
  .object(partyFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type PartyPatch = z.infer<typeof partyPatchSchema>;

const geofence = {
  geofenceLat: z.number().min(-90).max(90).nullish(),
  geofenceLng: z.number().min(-180).max(180).nullish(),
  geofenceRadiusM: z.number().int().min(1).max(100000).nullish(),
};

export function geofenceRule(
  p: { geofenceLat?: number | null; geofenceLng?: number | null; geofenceRadiusM?: number | null },
  ctx: z.RefinementCtx,
): void {
  const n = [p.geofenceLat, p.geofenceLng, p.geofenceRadiusM].filter((v) => v != null).length;
  if (n !== 0 && n !== 3) {
    ctx.addIssue({ code: "custom", path: ["geofenceLat"], message: "Give latitude, longitude and radius together" });
  }
}

const projectFields = {
  code: text(30),
  name: text(150),
  type: z.enum(PROJECT_TYPES),
  clientPartyId: z.string().uuid().nullish(),
  siteAddress: text(500),
  stateCode,
  ...geofence,
  /** Pass 13, 2.7: CA to confirm; empty keeps today's behaviour. */
  gstScheme: z.enum(GST_SCHEMES).nullish(),
};

export const projectCreateSchema = z.object(projectFields).strict().superRefine(geofenceRule);
export type ProjectCreate = z.infer<typeof projectCreateSchema>;

export const projectPatchSchema = z
  .object({ ...projectFields, status: z.enum(PROJECT_STATUSES) })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type ProjectPatch = z.infer<typeof projectPatchSchema>;

/** Editable settings (only the seeded keys) and the shape each value must have. */
export const SETTING_SCHEMAS = {
  "company.name": text(150),
  /** Printed on the tax invoice (CGST Rule 46); empty until the owner enters it. */
  "company.address": z.string().trim().max(500),
  "company.state_code": stateCode,
  "company.gstin": gstinSchema.nullable(),
  "gst.rates": z.array(z.number().int().min(0).max(10000)).min(1).max(30),
  "approval.owner_self_approve": z.boolean(),
  "labour.hours_per_day": z.number().positive().max(24),
  "labour.ot_multiplier": z.number().min(1).max(10),
  "tds.sections": tdsSectionsSchema,
  /** Pass 12, 4.5: the 194C single-bill limit (paise); null until the CA confirms. A warning only. */
  "tds.194c_single_limit_paise": z.number().int().min(0).nullable(),
  /** Pass 12, 4.5: the 194C limit for a contractor's bills in a year (paise); null until the CA confirms. A warning only. */
  "tds.194c_year_limit_paise": z.number().int().min(0).nullable(),
  /** Purchase orders above this total (paise) are approved by the owner only; null: always the owner. */
  "po.owner_approval_threshold_paise": z.number().int().min(0).nullable(),
  /** A GRN may take a line this far past its ordered quantity (percent). */
  "grn.over_receipt_tolerance_pct": z.number().min(0).max(100),
  /** 3-way match: quantity and rate differences within this percent count as matched. */
  "match.tolerance_pct": z.number().min(0).max(100),
  /** Physical stock audit: a count off the book by more than this percent is flagged for approval with a reason. */
  "stock_audit.tolerance_pct": z.number().min(0).max(100),
  /** A tool costing at least this much per piece is capitalised (Tools & Equipment); cheaper tools are charged to the project. Machinery is always capitalised. */
  "assets.capitalisation_threshold_paise": z.number().int().min(0),
  /** Every asset is due a physical check-in at site this many days after the last one. */
  "assets.verification_interval_days": z.number().int().min(1).max(730),
  /** Default defect liability period offered on a handover, in months. */
  "dlp.default_months": z.number().int().min(0).max(120),
  /** Days a client defect ticket may stay open before it is overdue (its default due date). */
  "dlp.ticket_sla_days": z.number().int().min(1).max(365),
  /** Warranties ending within this many days are listed as expiring. */
  "warranty.alert_days": z.number().int().min(1).max(365),
  /** GST on turnkey construction (bps; 1800 = 18%). CA to confirm. */
  "sales.gst_bps": z.number().int().min(0).max(10000),
  /** GST on residential unit sales in our developments (bps). CA to confirm. */
  "sales.unit_gst_bps": z.number().int().min(0).max(10000),
  /** Pass 13, 2.7: GST on an agreed extra (a development charge) on a land-sale project; CA to confirm. */
  "sales.land_extra_gst_bps": z.number().int().min(0).max(10000),
  "sales.quote_validity_days": z.number().int().min(1).max(365),
  /** A manager may approve quotations discounted up to this far off the rate card (bps); null: only the owner approves discounts. */
  "sales.manager_discount_limit_bps": z.number().int().min(0).max(10000).nullable(),
  /** Default construction-linked payment schedule. */
  "sales.payment_stages": paymentStagesSchema,
  /** Channel partner commission on the agreement value (bps; 100 = 1%). */
  "sales.commission_bps": z.number().int().min(0).max(10000),
  /** TDS deducted on commission (section 194H, bps). CA to confirm the rate. */
  "sales.commission_tds_bps": z.number().int().min(0).max(10000),
  /** The highest commission a partner may be given (bps); above it only the owner sets the rate. */
  "sales.max_commission_bps": z.number().int().min(0).max(10000),
  /** Days a pre-booking holds a unit before the hold expires. */
  "sales.hold_days": z.number().int().min(1).max(365),
  /** JV approvals expiring within this many days are flagged. */
  "jv.expiry_alert_days": z.number().int().min(1).max(365),
  /** The dashboard design everyone sees unless they picked their own (web design registry id). */
  "dashboard.default_design": z.string().trim().min(1).max(60).regex(/^[a-z0-9-]+$/),
  /** Escalation evaluator: hours between automatic runs (0 turns the timer off; it still runs on request). */
  "escalation.interval_minutes": z.number().int().min(0).max(1440),
  /** Pass 8, 4.2: minimum daily wage per skill as notified by MP; the owner enters it. */
  "labour.min_daily_wage": minDailyWageSchema,
  /** Pass 8, 4.7: how a quotation's cost fills the budget heads (null until the owner sets it). */
  "budget.split_bps": budgetSplitSchema.nullable(),
  /** Pass 8, 4.6: the first month whose returns are tracked (blank: the month of the first journal). */
  "compliance.start_period": z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, "Enter a month as YYYY-MM").nullable(),
  /** Pass 9, 1.2: cash paid to one person in a day above this warns (section 40A(3), 1961 Act; CA to confirm). */
  "cash.payment_day_limit_paise": z.number().int().min(0),
  /** Pass 9, 1.2: cash received from one person in a day at or above this needs the owner (section 269ST, 1961 Act; CA to confirm). */
  "cash.receipt_limit_paise": z.number().int().min(0),
  /** Pass 9, 2.4: our bank account for clients' payments, on every demand; null until the owner enters it. */
  "company.client_bank": bankSchema
    .extend({
      accountName: text(100),
      upiId: z.string().trim().regex(/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/, "Enter a UPI ID like name@bank").optional(),
    })
    .nullable(),
  /** Pass 9, 4.4: the office WhatsApp number a client sends defects to, printed on the handover pack. */
  "company.office_whatsapp": z.string().trim().regex(/^\+?\d{10,15}$/, "Phone must be 10 to 15 digits").nullable(),
  /** Pass 9, 4.5: GST returns monthly, or quarterly under QRMP (CA to confirm). */
  "gst.filing_frequency": z.enum(GST_FILING_FREQUENCIES),
  /** Pass 9, 4.5: the days of the month after a quarter on which quarterly GSTR-1 and GSTR-3B fall due, from the CA. */
  "gst.qrmp_days": qrmpDaysSchema,
  /** Pass 9, 4.8: the dashboard design each role starts on (owner). */
  "dashboard.role_defaults": dashboardRoleDefaultsSchema,
  /** Pass 10, 1.3: the portal's credit when the books start, and its month (null: start from the first GST document). */
  "gst.itc_opening": gstItcOpeningSchema.nullable(),
  /** Pass 10, 4.2: the fewest defect repair months for a development unit (RERA Act section 14(3); CA or lawyer to confirm). */
  "dlp.development_months": z.number().int().min(1).max(120),
  /** Pass 10, 4.2: days a development unit's defect ticket may stay open. */
  "dlp.development_ticket_days": z.number().int().min(1).max(365),
  "tax.advance_tax_estimate": advanceTaxEstimateSchema,
  /** Pass 11, 1.3: the firm's PAN (must be the one inside company.gstin) and TAN; null until the owner enters them. */
  "company.pan": panSchema.nullable(),
  "company.tan": tanSchema.nullable(),
  /** Pass 11, 3.6: the headcount on a day that prompts "ask your labour consultant about registration" (the owner sets it). */
  "labour.headcount_watch": z.number().int().min(1).max(1000),
  /** Pass 11, 4.8: the day of the last restore drill (owner); null until one is done. */
  "backup.restore_drill_on": dateSchema.nullable(),
  /** Pass 11, 4.10: the GST registration date and the TAN allotment date (owner); null when not recorded. */
  "company.gst_registered_on": dateSchema.nullable(),
  "company.tan_allotted_on": dateSchema.nullable(),
  /** Pass 11, 4.13: Getting started steps marked not needed (written by its own route, owner). */
  "setup.not_needed": z.record(z.string(), z.object({ by: z.string().uuid(), at: z.string(), reason: z.string().min(3).max(200) }).strict()),
  /** Pass 13, 1.2: whether a supervisor may pay a site spend from his own UPI (the office repays it). */
  "site.own_upi_allowed": z.boolean(),
  // Pass 13, 1.5: curing and props-out days, empty until the engineer fills them.
  "quality.curing_days": curingDaysSettingSchema,
  "quality.props_out_days": propsOutDaysSettingSchema,
  /** Pass 13, 2.6: our Google review link, added to the thank-you a week after a job; null for none. */
  "company.google_review_url": z.string().trim().max(300).regex(/^https:\/\/\S+$/, "Enter the link starting with https://").nullable(),
} as const satisfies Record<string, z.ZodTypeAny>;

/**
 * Pass 10, 1.8: a party's reply to the balance confirmation as on a date. Confirmed needs the
 * reply filed in Documents; differs needs a note (the API answers with the messages).
 */
export const balanceConfirmationSchema = z
  .object({
    partyId: z.string().uuid(),
    asOf: dateSchema,
    status: z.enum(["confirmed", "differs"]),
    replyDocumentId: z.string().uuid().nullish(),
    note: z.string().trim().max(500).nullish(),
  })
  .strict();
export type BalanceConfirmationInput = z.infer<typeof balanceConfirmationSchema>;

/** Pass 10, 1.9: shown with the micro and small supplier dues as on 31 March. */
export const MSME_YEAR_END_NOTE =
  "Paid after its limit, the bill is allowed only in the year it is paid (section 43B(h) of the 1961 Act). CA to confirm the 2025 Act section.";

/** Pass 11, 1.5: the GST portal's state codes (01 to 38 and 97), for the party's State picker. */
export const GST_STATE_CODES: ReadonlyArray<{ code: string; name: string }> = [
  { code: "01", name: "Jammu and Kashmir" },
  { code: "02", name: "Himachal Pradesh" },
  { code: "03", name: "Punjab" },
  { code: "04", name: "Chandigarh" },
  { code: "05", name: "Uttarakhand" },
  { code: "06", name: "Haryana" },
  { code: "07", name: "Delhi" },
  { code: "08", name: "Rajasthan" },
  { code: "09", name: "Uttar Pradesh" },
  { code: "10", name: "Bihar" },
  { code: "11", name: "Sikkim" },
  { code: "12", name: "Arunachal Pradesh" },
  { code: "13", name: "Nagaland" },
  { code: "14", name: "Manipur" },
  { code: "15", name: "Mizoram" },
  { code: "16", name: "Tripura" },
  { code: "17", name: "Meghalaya" },
  { code: "18", name: "Assam" },
  { code: "19", name: "West Bengal" },
  { code: "20", name: "Jharkhand" },
  { code: "21", name: "Odisha" },
  { code: "22", name: "Chhattisgarh" },
  { code: "23", name: "Madhya Pradesh" },
  { code: "24", name: "Gujarat" },
  { code: "25", name: "Daman and Diu" },
  { code: "26", name: "Dadra and Nagar Haveli and Daman and Diu" },
  { code: "27", name: "Maharashtra" },
  { code: "28", name: "Andhra Pradesh (before division)" },
  { code: "29", name: "Karnataka" },
  { code: "30", name: "Goa" },
  { code: "31", name: "Lakshadweep" },
  { code: "32", name: "Kerala" },
  { code: "33", name: "Tamil Nadu" },
  { code: "34", name: "Puducherry" },
  { code: "35", name: "Andaman and Nicobar Islands" },
  { code: "36", name: "Telangana" },
  { code: "37", name: "Andhra Pradesh" },
  { code: "38", name: "Ladakh" },
  { code: "97", name: "Other Territory" },
];

/** Unregistered purchases and the state of supply (Pass 11, 1.5). */
export const PARTY_STATE_NOTE = "Unregistered purchases and the state of supply: CA to confirm.";

/** Pass 11, 1.8: a party's name for the duplicate check: lower case, runs of spaces and punctuation as one space. */
export function normalisePartyName(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Pass 11, 1.8: the last ten digits of a phone with at least ten (so +91 98000 00001 is 9800000001). */
export function phoneTail(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/** Pass 11, 1.7: the party list's columns, in this order (the export adds the bank columns after them). */
export const PARTY_IMPORT_HEADER = ["type", "name", "gstin", "pan", "phone", "state_code", "address", "credit_days", "msme_type"] as const;
/** The export only: bank details leave the app for the owner and the accountant, and never come in by a list. */
export const PARTY_EXPORT_HEADER = [...PARTY_IMPORT_HEADER, "bank_account_name", "bank_account_no", "bank_ifsc"] as const;
export const PARTY_IMPORT_MAX_ROWS = 500;
