import { z } from "zod";
import { dateSchema } from "./accounting";

/** QA/QC inspection numbers, taken on submit. */
export const QA_INSPECTION_PREFIX = "QI";
/** Handover certificate numbers, taken when the certificate is issued. */
export const HANDOVER_PREFIX = "HC";
/** Snag numbers, taken when the snag is logged. */
export const SNAG_PREFIX = "SNG";
/** DLP defect ticket numbers, taken when the ticket is logged. */
export const DLP_TICKET_PREFIX = "DT";

/** Construction stages a checklist (and an inspection) belongs to, in building order. */
export const QA_STAGES = [
  "excavation",
  "pcc",
  "rcc_footing",
  "rcc_column",
  "rcc_slab",
  "brickwork",
  "plaster",
  "plumbing",
  "electrical",
  "waterproofing",
  "flooring",
  "finishing",
  "other",
] as const;
export type QaStage = (typeof QA_STAGES)[number];
export const QA_STAGE_LABEL: Record<QaStage, string> = {
  excavation: "Excavation",
  pcc: "PCC",
  rcc_footing: "RCC footing",
  rcc_column: "RCC column",
  rcc_slab: "RCC beam & slab",
  brickwork: "Brickwork",
  plaster: "Plaster",
  plumbing: "Plumbing",
  electrical: "Electrical",
  waterproofing: "Waterproofing",
  flooring: "Flooring & tiling",
  finishing: "Finishing",
  other: "Other",
};

export const QA_ITEM_RESULTS = ["pass", "fail", "na"] as const;
export type QaItemResult = (typeof QA_ITEM_RESULTS)[number];
/** An inspection's outcome once every item is checked: any fail fails it. */
export const QA_RESULTS = ["pass", "fail"] as const;
export type QaResult = (typeof QA_RESULTS)[number];

export const SNAG_CATEGORIES = ["civil", "plaster", "plumbing", "electrical", "carpentry", "painting", "tiling", "waterproofing", "fixtures", "other"] as const;
export type SnagCategory = (typeof SNAG_CATEGORIES)[number];
export const SNAG_CATEGORY_LABEL: Record<SnagCategory, string> = {
  civil: "Civil",
  plaster: "Plaster",
  plumbing: "Plumbing",
  electrical: "Electrical",
  carpentry: "Carpentry & doors",
  painting: "Painting",
  tiling: "Tiling",
  waterproofing: "Waterproofing / leakage",
  fixtures: "Fixtures & fittings",
  other: "Other",
};
export const SEVERITIES = ["minor", "major", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
/** Snags and DLP tickets: open → fixed (a fix awaits checking) → closed (fix accepted). */
export const DEFECT_STATUSES = ["open", "fixed", "closed"] as const;
export type DefectStatus = (typeof DEFECT_STATUSES)[number];
export const ASSIGNEE_TYPES = ["user", "contractor"] as const;
export type AssigneeType = (typeof ASSIGNEE_TYPES)[number];
/** What a rectification (a recorded fix with after-photos) is for. */
export const RECTIFICATION_SUBJECTS = ["snag", "dlp_ticket"] as const;
export type RectificationSubject = (typeof RECTIFICATION_SUBJECTS)[number];

export const WARRANTY_CATEGORIES = ["lift", "pump", "waterproofing", "solar", "electrical_panel", "dg_set", "fittings", "appliances", "structure", "other"] as const;
export type WarrantyCategory = (typeof WARRANTY_CATEGORIES)[number];
export const WARRANTY_CATEGORY_LABEL: Record<WarrantyCategory, string> = {
  lift: "Lift",
  pump: "Pump & motor",
  waterproofing: "Waterproofing",
  solar: "Solar system",
  electrical_panel: "Electrical panel",
  dg_set: "DG set",
  fittings: "Sanitary & CP fittings",
  appliances: "Appliances",
  structure: "Structure",
  other: "Other",
};

/** What is handed to the client with the keys; each is ticked on the certificate. */
export const DEFAULT_HANDOVER_CHECKLIST = [
  "Main door and room keys",
  "Electricity meter reading noted",
  "Water meter reading noted",
  "Warranty cards and manuals",
  "As-built drawings (plumbing, electrical)",
  "Completion / occupancy papers",
] as const;

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);

// --- checklist templates ------------------------------------------------------------------------

export const qaTemplateItemSchema = z
  .object({
    text: text(300),
    /** A critical check that fails holds billing even when the rest pass (all fails do). */
    critical: z.boolean().default(false),
    /** What "pass" means: tolerance, standard, how to check. */
    hint: text(300).nullish(),
  })
  .strict();

const templateFields = {
  code: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,29}$/, "Code: letters, digits and dashes, up to 30")),
  name: text(120),
  stage: z.enum(QA_STAGES),
  description: text(500).nullish(),
  items: z.array(qaTemplateItemSchema).min(1, "A checklist needs at least one check").max(80),
  /**
   * Pass 12, 3.10: the trade the checklist checks (a TRADES key), so a works job proposes it;
   * null for a whole-house check. The API refuses a key that is not a trade.
   */
  trade: z.string().trim().min(1).max(40).nullish(),
};

export const qaTemplateCreateSchema = z.object(templateFields).strict();
export type QaTemplateCreate = z.infer<typeof qaTemplateCreateSchema>;
export const qaTemplatePatchSchema = z
  .object({ ...templateFields, active: z.boolean() })
  .omit({ code: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type QaTemplatePatch = z.infer<typeof qaTemplatePatchSchema>;

// --- inspections --------------------------------------------------------------------------------

/** Milestones are matched without regard to case or extra spaces ("Plinth  level" = "plinth level"). */
export function normalizeMilestone(m: string): string {
  return m.trim().replace(/\s+/g, " ").toLowerCase();
}

export const qaInspectionCreateSchema = z
  .object({
    projectId: uuid,
    templateId: uuid,
    inspectionDate: dateSchema,
    /** Where on site: "Block A, 2nd floor slab", "Villa 4 footings". */
    location: text(120),
    /** Pass 11, 4.4: a place from the site's list; its name becomes the location. Null for Other. */
    placeId: uuid.nullish(),
    /** The billing milestone this check gates (e.g. "Plinth", "Slab 1"); a failed check holds it. */
    milestone: text(100).nullish(),
    /** The failed inspection this one re-checks after rework. */
    reinspectionOf: uuid.nullish(),
    note: text(500).nullish(),
    /** Whose work is checked: a failure holds only this work order's RA bills and stages. */
    workOrderId: uuid.nullish(),
    /** The check concerns every contractor's work on this stage (for example a shared slab). */
    projectWide: z.boolean().optional(),
  })
  .strict()
  .refine((q) => !(q.projectWide && q.workOrderId), { path: ["projectWide"], message: "Choose one work order or the whole site, not both" });
export type QaInspectionCreate = z.infer<typeof qaInspectionCreateSchema>;

export const qaInspectionPatchSchema = z
  .object({
    inspectionDate: dateSchema,
    location: text(120),
    placeId: uuid.nullable(),
    milestone: text(100).nullable(),
    note: text(500).nullable(),
    items: z
      .array(z.object({ lineNo: z.number().int().min(1), result: z.enum(QA_ITEM_RESULTS).nullable(), remark: text(300).nullish() }).strict())
      .max(80),
  })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type QaInspectionPatch = z.infer<typeof qaInspectionPatchSchema>;

/** Outcome of a checklist: incomplete while any item is unchecked, else fail if any item failed. */
export function inspectionOutcome(results: ReadonlyArray<QaItemResult | null>): QaResult | "incomplete" {
  if (results.length === 0 || results.some((r) => r === null)) return "incomplete";
  return results.includes("fail") ? "fail" : "pass";
}

// --- snags, fixes, handover ---------------------------------------------------------------------

const assigneeFields = {
  assigneeType: z.enum(ASSIGNEE_TYPES),
  assigneeUserId: uuid.nullish(),
  assigneeContractorId: uuid.nullish(),
};
function checkAssignee(v: { assigneeType?: AssigneeType; assigneeUserId?: string | null; assigneeContractorId?: string | null }, ctx: z.RefinementCtx) {
  if (v.assigneeType === "user" && !v.assigneeUserId) ctx.addIssue({ code: "custom", path: ["assigneeUserId"], message: "Choose who will fix it" });
  if (v.assigneeType === "contractor" && !v.assigneeContractorId) ctx.addIssue({ code: "custom", path: ["assigneeContractorId"], message: "Choose the contractor who will fix it" });
}

const snagFields = {
  projectId: uuid,
  /** Flat, villa or block: "Flat 302", "Villa 4". */
  unit: text(60),
  /** Room or area within it: "Master bathroom". */
  location: text(120),
  /** Pass 11, 4.4: a place from the site's list; its name becomes the location. Null for Other. */
  placeId: uuid.nullish(),
  description: text(500),
  category: z.enum(SNAG_CATEGORIES),
  severity: z.enum(SEVERITIES),
  ...assigneeFields,
  dueDate: dateSchema.nullish(),
};
export const snagCreateSchema = z.object(snagFields).strict().superRefine(checkAssignee);
export type SnagCreate = z.infer<typeof snagCreateSchema>;
export const snagPatchSchema = z
  .object(snagFields)
  .omit({ projectId: true })
  .partial()
  .strict()
  .superRefine((v, ctx) => {
    if (Object.keys(v).length === 0) ctx.addIssue({ code: "custom", message: "Nothing to update" });
    checkAssignee(v, ctx);
  });
export type SnagPatch = z.infer<typeof snagPatchSchema>;

export const rectificationCreateSchema = z.object({ note: text(500) }).strict();

const handoverFields = {
  projectId: uuid,
  unit: text(60),
  handoverDate: dateSchema,
  /** Who takes the keys (the client or their representative). */
  receivedBy: text(120),
  /** Defect liability period from the handover date, in months. */
  dlpMonths: z.number().int().min(0).max(120),
  /** Pass 10, 4.1: why the handover gives fewer months than the signed agreement (5 to 300 characters; the API checks). */
  dlpReason: z.string().trim().max(300).nullish(),
  checklist: z.array(z.object({ label: text(150), handed: z.boolean(), note: text(150).nullish() }).strict()).max(30),
  notes: text(1000).nullish(),
};
export const handoverCreateSchema = z.object(handoverFields).strict();
export type HandoverCreate = z.infer<typeof handoverCreateSchema>;
export const handoverPatchSchema = z
  .object(handoverFields)
  .omit({ projectId: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type HandoverPatch = z.infer<typeof handoverPatchSchema>;

// --- warranty register --------------------------------------------------------------------------

const warrantyFields = {
  projectId: uuid,
  unit: text(60).nullish(),
  item: text(150),
  category: z.enum(WARRANTY_CATEGORIES),
  vendorId: uuid.nullish(),
  /** Supplier or service company as printed on the warranty card (when not a vendor in the ERP). */
  vendorName: text(150).nullish(),
  contact: text(150).nullish(),
  startDate: dateSchema,
  periodMonths: z.number().int().min(1).max(360),
  /** Warranty card, invoice or serial number. */
  reference: text(100).nullish(),
  notes: text(500).nullish(),
};
export const warrantyCreateSchema = z
  .object(warrantyFields)
  .strict()
  .refine((w) => w.vendorId || w.vendorName, { path: ["vendorName"], message: "Choose the vendor or type the supplier's name" });
export type WarrantyCreate = z.infer<typeof warrantyCreateSchema>;
export const warrantyPatchSchema = z
  .object({ ...warrantyFields, active: z.boolean() })
  .omit({ projectId: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type WarrantyPatch = z.infer<typeof warrantyPatchSchema>;

/** `months` calendar months after an ISO date, clamped to the month's end (31 Jan + 1 → 28/29 Feb). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${String(nm + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Last day a warranty (or a DLP) covers: the start plus the period, less a day. */
export function coverEndsOn(startDate: string, months: number): string {
  const end = new Date(`${addMonths(startDate, months)}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}

// --- DLP defect tickets -------------------------------------------------------------------------

const ticketFields = {
  projectId: uuid,
  /** The handed-over unit the defect is in. */
  handoverId: uuid,
  reportedOn: dateSchema,
  /** Client or occupant who reported it. */
  reportedBy: text(120),
  contact: text(60).nullish(),
  description: text(500),
  category: z.enum(SNAG_CATEGORIES),
  severity: z.enum(SEVERITIES),
  /** The contractor the rectification is routed to (whose retention it holds). */
  contractorId: uuid.nullish(),
  dueDate: dateSchema.nullish(),
};
export const dlpTicketCreateSchema = z.object(ticketFields).strict();
export type DlpTicketCreate = z.infer<typeof dlpTicketCreateSchema>;
export const dlpTicketPatchSchema = z
  .object(ticketFields)
  .omit({ projectId: true, handoverId: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type DlpTicketPatch = z.infer<typeof dlpTicketPatchSchema>;

// --- stages that need a passed inspection before billing (Pass 7) ------------------------------

/** The whole list of a project's stages that need a passed inspection; it replaces the saved list. */
export const qaBillingStagesSchema = z.object({ names: z.array(text(100)).max(50) }).strict();
export type QaBillingStages = z.infer<typeof qaBillingStagesSchema>;

// --- Pass 8, 4.3: concrete cube register (research QA1) ----------------------------------------

export const CUBE_GRADES = ["M15", "M20", "M25", "M30"] as const;
export type CubeGrade = (typeof CUBE_GRADES)[number];
/** Characteristic strength fck (N/mm²) of each grade. */
export const CUBE_FCK: Record<CubeGrade, number> = { M15: 15, M20: 20, M25: 25, M30: 30 };
export const CUBE_STATUSES = ["awaiting_7", "awaiting_28", "pass", "below_grade"] as const;
export type CubeStatus = (typeof CUBE_STATUSES)[number];
export const CUBE_STATUS_LABEL: Record<CubeStatus, string> = {
  awaiting_7: "Awaiting 7-day result",
  awaiting_28: "Awaiting 28-day result",
  pass: "Meets grade",
  below_grade: "Below grade",
};
/** Shown beside the register: Aghora checks the 28-day average against fck only. */
export const CUBE_TABLE11_NOTE = "Table 11 check: engineer to confirm";

/**
 * Samples IS 456:2000 clause 15.2.2 expects for a pour of `volumeCum` m³: 1 up to 5, 2 up to 15,
 * 3 up to 30, 4 up to 50, then one more for each further 50 m³ or part.
 */
export function cubeSamplesExpected(volumeCum: number): number {
  if (volumeCum <= 5) return 1;
  if (volumeCum <= 15) return 2;
  if (volumeCum <= 30) return 3;
  if (volumeCum <= 50) return 4;
  return 4 + Math.ceil((volumeCum - 50) / 50);
}

/** The 28-day result alone decides (clause 16): at or above fck meets the grade. */
export function cubeStatus(s: { grade: CubeGrade; result7Mpa: string | number | null; result28Mpa: string | number | null }): CubeStatus {
  if (s.result28Mpa == null) return s.result7Mpa == null ? "awaiting_7" : "awaiting_28";
  return Number(s.result28Mpa) >= CUBE_FCK[s.grade] ? "pass" : "below_grade";
}

const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Test dates: 7 and 28 days after casting. */
export function cubeDueDates(castOn: string): { due7: string; due28: string } {
  return { due7: plusDays(castOn, 7), due28: plusDays(castOn, 28) };
}

const mpa = z.string().trim().regex(/^\d{1,3}(\.\d)?$/, "Enter N/mm² with at most one decimal, e.g. 21.5");
export const cubeSampleCreateSchema = z
  .object({
    projectId: z.string().uuid(),
    inspectionId: z.string().uuid().nullish(),
    castOn: dateSchema,
    element: z.string().trim().min(1, "Say which element was cast").max(120),
    grade: z.enum(CUBE_GRADES),
    volumeCum: z.string().trim().regex(/^\d{1,6}(\.\d{1,2})?$/, "Enter the volume in m³").refine((v) => Number(v) > 0, "Enter a volume above zero"),
    samples: z.number().int().min(1).max(500),
    /** Pass 13, 1.5: the cement in the pour, for its curing days. */
    cementKind: z.enum(["opc", "ppc", "psc", "other"]).nullish(),
  })
  .strict();
export type CubeSampleCreate = z.infer<typeof cubeSampleCreateSchema>;
/** Each result is the average of the three cubes of a sample. */
export const cubeSamplePatchSchema = z
  .object({
    result7Mpa: mpa.nullish(),
    result28Mpa: mpa.nullish(),
    tested28On: dateSchema.nullish(),
    /** The engineer's action on a below-grade result (owner or manager). */
    actionNote: z.string().trim().min(3, "Say what was done").max(500).optional(),
    /** Pass 13, 1.5: the cement in the pour (sets its curing date). */
    cementKind: z.enum(["opc", "ppc", "psc", "other"]).nullish(),
  })
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type CubeSamplePatch = z.infer<typeof cubeSamplePatchSchema>;

/**
 * Pass 9, 4.3 (research QA1): body of POST /api/handovers/:id/approve (issue). With money due from
 * the client, the owner ticks "Hand over with ₹x due" (the figure shown) and writes a note.
 */
export const handoverIssueSchema = z
  .object({
    comment: z.string().max(500).optional(),
    acknowledgeDuesPaise: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    note: z.string().trim().min(3, "Write why the keys are handed over with money due").max(300).optional(),
  })
  .strict();
export type HandoverIssue = z.infer<typeof handoverIssueSchema>;

/** Pass 9 review I-2: the booking a handover is for, when its unit matches no single booking. */
export const handoverBookingSchema = z
  .object({
    bookingId: z.string().uuid().optional(),
    /** The owner only: the handover is for no booking (a clubhouse, a common area), with why. */
    noBookingReason: z.string().trim().min(5, "Say in a few words why this handover is for no booking").max(300).optional(),
  })
  .strict()
  .refine((b) => (b.bookingId ? 1 : 0) + (b.noBookingReason ? 1 : 0) === 1, "Choose the booking, or say why there is none");

/** Pass 10, 4.3 (research QA2): the two papers a handover files in Documents. */
export const HANDOVER_PAPER_KINDS = ["signed_certificate", "test_records"] as const;
export type HandoverPaperKind = (typeof HANDOVER_PAPER_KINDS)[number];
export const HANDOVER_PAPER_LABEL: Record<HandoverPaperKind, string> = {
  signed_certificate: "Signed handover certificate",
  test_records: "Test records",
};
/** Link a filed document (`documentId`), or take it off (`documentId: null`, the owner, with a reason). */
export const handoverPaperSchema = z
  .object({
    kind: z.enum(HANDOVER_PAPER_KINDS),
    documentId: z.string().uuid().nullable(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();
export type HandoverPaperInput = z.infer<typeof handoverPaperSchema>;

/** Pass 10, 4.5 (research QA3): the joint inspection with the client at the end of the defect repair period. */
export const handoverEndInspectionSchema = z
  .object({
    inspectedOn: dateSchema,
    note: z.string().trim().min(3, "Say what was found, in a few words").max(500),
  })
  .strict();
export type HandoverEndInspection = z.infer<typeof handoverEndInspectionSchema>;

// --- Pass 11, 4.4: one name for each place on a site ---------------------------------------------

/** The rooms filled under each floor of a project's booked quotation. */
export const COMMON_ROOMS = ["Living", "Kitchen", "Bedroom 1", "Bedroom 2", "Bath", "Staircase", "Balcony"] as const;
/** Places filled once for the whole site, after the floors. */
export const SITE_PLACES = ["Terrace", "Parking", "Outside"] as const;

const placeName = z.string().trim().min(2, "A place name needs at least 2 letters").max(80);
export const placeCreateSchema = z
  .object({ name: placeName, floor: z.string().trim().min(1).max(60).nullish(), sort: z.number().int().min(0).max(100_000).optional() })
  .strict();
export type PlaceCreate = z.infer<typeof placeCreateSchema>;
export const placePatchSchema = z
  .object({ name: placeName, floor: z.string().trim().min(1).max(60).nullable(), sort: z.number().int().min(0).max(100_000), active: z.boolean() })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type PlacePatch = z.infer<typeof placePatchSchema>;

// --- Pass 12, 3.10: checklists by trade -------------------------------------------------------

/** Shown on the checklist page: the starter checks are a first draft. */
export const STARTER_CHECKLIST_NOTE = "The starter checks are a first draft for the firm's engineer to edit.";

// --- Pass 12, 3.11: a works completion note ----------------------------------------------------

/** What a works job's completion note checks; no keys or meter readings. */
export const DEFAULT_WORKS_HANDOVER_CHECKLIST = [
  "Work areas cleaned and debris removed",
  "Snags agreed with the client closed",
  "Client's leftover material returned (see Client material)",
  "Final measurement signed by the client",
] as const;

/** Hand over the job: a works booking's completion note. The unit is the booking number. */
export const worksHandoverCreateSchema = z
  .object({
    handoverDate: dateSchema,
    /** Who signs for the client. */
    receivedBy: z.string().trim().min(1).max(120),
    dlpMonths: z.number().int().min(0).max(120),
    /** Why fewer months than the quotation offered (5 to 300 characters; the API checks). */
    dlpReason: z.string().trim().max(300).nullish(),
    checklist: z.array(z.object({ label: z.string().trim().min(1).max(150), handed: z.boolean(), note: z.string().trim().min(1).max(150).nullish() }).strict()).max(30),
    notes: z.string().trim().min(1).max(1000).nullish(),
  })
  .strict();
export type WorksHandoverCreate = z.infer<typeof worksHandoverCreateSchema>;

/** The completion note's line for its defect repair months. */
export const worksDefectText = (months: number) => (months === 0 ? "No defect repair period." : `Defect repair: ${months} ${months === 1 ? "month" : "months"} from the completion date.`);

// --- Pass 13, 1.5: curing and props-out dates after a pour (research QA1) ------------------------

export const CEMENT_KINDS = ["opc", "ppc", "psc", "other"] as const;
export type CementKind = (typeof CEMENT_KINDS)[number];
export const CEMENT_KIND_LABEL: Record<CementKind, string> = { opc: "OPC", ppc: "PPC", psc: "PSC (slag)", other: "Other" };
export const PROPS_ELEMENTS = ["slab", "beam", "column", "other"] as const;
export type PropsElement = (typeof PROPS_ELEMENTS)[number];
export const PROPS_ELEMENT_LABEL: Record<PropsElement, string> = { slab: "Slab", beam: "Beam", column: "Column", other: "Other" };
/** Shown beside the curing and props-out days in Settings: the app takes nothing from IS 456 itself. */
export const CURING_ENGINEER_NOTE = "Engineer to confirm: IS 456 clauses 13.5.1 and 11.3";

/** The element kind a pour's free-text element reads as, for its props-out days. */
export function propsElementOf(element: string): PropsElement {
  const e = element.toLowerCase();
  if (/\bslab/.test(e)) return "slab";
  if (/\bbeam/.test(e)) return "beam";
  if (/\bcolumn/.test(e)) return "column";
  return "other";
}

/** Curing until and props out after: pour date + the setting's days, or null where the setting is empty. */
export function curingDates(
  pour: { castOn: string; element: string; cementKind: CementKind | null },
  curingDays: Partial<Record<CementKind, number | null>> | null,
  propsDays: Partial<Record<PropsElement, number | null>> | null,
): { curingUntil: string | null; propsOutAfter: string | null } {
  const cure = pour.cementKind ? curingDays?.[pour.cementKind] : null;
  const props = propsDays?.[propsElementOf(pour.element)];
  return { curingUntil: cure == null ? null : plusDays(pour.castOn, cure), propsOutAfter: props == null ? null : plusDays(pour.castOn, props) };
}

const dayCount = z.number().int().min(0).max(60).nullable();
export const curingDaysSettingSchema = z.object({ opc: dayCount, ppc: dayCount, psc: dayCount, other: dayCount }).strict();
export const propsOutDaysSettingSchema = z.object({ slab: dayCount, beam: dayCount, column: dayCount, other: dayCount }).strict();

/** POST /api/pours/:id/curing: a day's curing done, with an optional photo already uploaded. */
export const curingTickSchema = z.object({ date: dateSchema, fileId: z.string().uuid().nullish() }).strict();
/** POST /api/pours/:id/props-out: props taken out; before the date, the engineer's name and why. */
export const propsOutSchema = z
  .object({
    date: dateSchema,
    engineerName: z.string().trim().min(2, "Enter the engineer's name").max(120).nullish(),
    reason: z.string().trim().min(3, "Say why").max(500).nullish(),
  })
  .strict();
