import { z } from "zod";
import { dateSchema } from "./accounting";
import { nonNegativeQtySchema, positiveQtySchema } from "./procurement";
import { ERROR_MESSAGES } from "../messages";

// --- document series ----------------------------------------------------------------------------

/** Physical stock audit (count sheet) numbers, taken on submit. */
export const STOCK_AUDIT_PREFIX = "SAU";
/** Inter-site stock transfer numbers, taken on approval. */
export const STOCK_TRANSFER_PREFIX = "STR";
/** Wastage log numbers, taken on submit. */
export const WASTAGE_PREFIX = "WST";
/** Asset write-off numbers, taken on submit. */
export const ASSET_WRITEOFF_PREFIX = "AWO";
/** Asset tags given when none is entered (AST/26-27/00001). */
export const ASSET_TAG_PREFIX = "AST";

// --- chart codes (stream B range 5600-5699; 5600 itself is Transport & Freight) ------------------

/** Material lost to wastage, breakage or spoilage at site; per project. */
export const WASTAGE_ACCOUNT = "5610";
/** Shortages (Dr) and excesses (Cr) found by physical stock audits; per project. */
export const STOCK_VARIANCE_ACCOUNT = "5620";
/** Tools below the capitalisation threshold, charged to the project when taken into use. */
export const SMALL_TOOLS_ACCOUNT = "5630";
/** Book value of capitalised assets written off (lost, stolen, damaged beyond repair). */
export const ASSET_LOSS_ACCOUNT = "5640";
export const PLANT_MACHINERY_ACCOUNT = "1210";
export const TOOLS_EQUIPMENT_ACCOUNT = "1220";

// --- enums --------------------------------------------------------------------------------------

export const WASTAGE_REASONS = ["transit_damage", "handling", "rework", "theft", "expiry"] as const;
export type WastageReason = (typeof WASTAGE_REASONS)[number];
export const WASTAGE_REASON_LABEL: Record<WastageReason, string> = {
  transit_damage: "Transit damage",
  handling: "Handling / breakage",
  rework: "Rework",
  theft: "Theft / pilferage",
  expiry: "Expiry / spoilage",
};

/** A charge against a contractor (wastage or a lost tool), deducted in a later RA bill. */
export const RECOVERY_STATUSES = ["open", "recovered", "waived"] as const;
export type RecoveryStatus = (typeof RECOVERY_STATUSES)[number];
export const RECOVERY_SOURCES = ["wastage", "asset_writeoff"] as const;
export type RecoverySource = (typeof RECOVERY_SOURCES)[number];

export const ASSET_CATEGORIES = ["tool", "machinery"] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];
/** Condition of an asset; written_off is final (lost, stolen or scrapped). */
export const ASSET_CONDITIONS = ["active", "under_repair", "damaged", "written_off"] as const;
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];
export const ASSET_CONDITION_LABEL: Record<AssetCondition, string> = {
  active: "Active",
  under_repair: "Under repair",
  damaged: "Damaged",
  written_off: "Lost / written off",
};
export const CUSTODIAN_TYPES = ["user", "contractor"] as const;
export type CustodianType = (typeof CUSTODIAN_TYPES)[number];
/** How an asset came on the register: taken out of a site's stock (a tool bought on a PO) or entered directly. */
export const ASSET_SOURCES = ["site_stock", "direct"] as const;
export type AssetSource = (typeof ASSET_SOURCES)[number];
export const ASSET_EVENTS = ["register", "transfer", "custody", "condition", "verify", "write_off"] as const;
export type AssetEvent = (typeof ASSET_EVENTS)[number];

// Each immediate update must respect the events that already established that state.
export const ASSET_DATE_EVENTS = {
  custody: ["transfer", "custody"],
  transfer: ["transfer", "custody", "verify", "write_off"],
  condition: ["condition", "verify"],
  writeoff: ["transfer"],
} as const satisfies Record<string, readonly AssetEvent[]>;

/** Earliest actual date on the visible history. The server rechecks the full history under lock. */
export function assetDateMinimum(
  acquiredOn: string,
  events: readonly { event: AssetEvent; date: string }[],
  action: keyof typeof ASSET_DATE_EVENTS,
): string {
  const relevant: readonly AssetEvent[] = ASSET_DATE_EVENTS[action];
  return events.reduce((min, e) => e.date > min && relevant.includes(e.event) ? e.date : min, acquiredOn);
}

export const WRITEOFF_REASONS = ["lost", "stolen", "damaged_beyond_repair", "scrapped"] as const;
export type WriteoffReason = (typeof WRITEOFF_REASONS)[number];
export const WRITEOFF_REASON_LABEL: Record<WriteoffReason, string> = {
  lost: "Lost",
  stolen: "Stolen",
  damaged_beyond_repair: "Damaged beyond repair",
  scrapped: "Scrapped",
};

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);

// --- physical stock audit -----------------------------------------------------------------------

/** Starts a count sheet for a site: the book quantity of every item there as of the date. */
export const stockAuditCreateSchema = z
  .object({ projectId: uuid, auditDate: dateSchema, note: text(500).nullish() })
  .strict();
export type StockAuditCreate = z.infer<typeof stockAuditCreateSchema>;

/** Counted quantities (null = not counted yet); an item not on the sheet is added (found at site). */
export const stockAuditCountSchema = z
  .object({
    note: text(500).nullish(),
    lines: z
      .array(z.object({ itemId: uuid, countedQty: nonNegativeQtySchema.nullable(), remark: text(200).nullish() }).strict())
      .max(500),
  })
  .strict();
export type StockAuditCount = z.infer<typeof stockAuditCountSchema>;

/**
 * Whether a count differs from the book by more than `tolerancePct` percent of the book
 * quantity. Anything found where the book shows none is beyond tolerance.
 */
export function beyondTolerance(bookMilli: bigint, countedMilli: bigint, tolerancePct: number): boolean {
  const diff = countedMilli > bookMilli ? countedMilli - bookMilli : bookMilli - countedMilli;
  if (diff === 0n) return false;
  const book = bookMilli < 0n ? -bookMilli : bookMilli;
  if (book === 0n) return true;
  return diff * 10000n > book * BigInt(Math.round(tolerancePct * 100));
}

// --- inter-site transfer ------------------------------------------------------------------------

export const stockTransferLineSchema = z.object({ itemId: uuid, qty: positiveQtySchema }).strict();

const transferFields = {
  fromProjectId: uuid,
  toProjectId: uuid,
  transferDate: dateSchema,
  vehicleNo: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.string().min(1).max(20)).nullish(),
  note: text(500).nullish(),
  lines: z.array(stockTransferLineSchema).min(1, "Add at least one item").max(100),
};

export const stockTransferCreateSchema = z
  .object({ ...transferFields, requestId: uuid.optional(), expectedOperatorId: uuid.optional() })
  .strict()
  .refine((t) => !!t.requestId === !!t.expectedOperatorId, { path: ["expectedOperatorId"], message: "Give both the request and original operator" })
  .refine((t) => t.fromProjectId !== t.toProjectId, { path: ["toProjectId"], message: "Choose a different site to send to" })
  .refine((t) => new Set(t.lines.map((l) => l.itemId)).size === t.lines.length, { path: ["lines"], message: "Each item can appear once" });
export type StockTransferCreate = z.infer<typeof stockTransferCreateSchema>;

export const stockTransferPatchSchema = z
  .object(transferFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type StockTransferPatch = z.infer<typeof stockTransferPatchSchema>;

// --- wastage ------------------------------------------------------------------------------------

const wastageFields = {
  projectId: uuid,
  wastageDate: dateSchema,
  itemId: uuid,
  qty: positiveQtySchema,
  reason: z.enum(WASTAGE_REASONS),
  /** What happened: where, how, who saw it. */
  note: text(500),
  /** The sub-contractor whose negligence caused it: its cost is recovered in their RA bill. */
  contractorId: uuid.nullish(),
};

export const wastageCreateSchema = z.object(wastageFields).strict();
export type WastageCreate = z.infer<typeof wastageCreateSchema>;

export const wastagePatchSchema = z
  .object(wastageFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type WastagePatch = z.infer<typeof wastagePatchSchema>;

/** Marks a recovery as deducted in an RA bill (stream A's RA bill, or a reference typed by hand). */
/**
 * A recovery settled outside an RA bill: the posted receipt (cash from the contractor) or journal
 * (set off against what we owe them) that credits 5310 Recoveries from Contractors for the site.
 */
export const recoveryRecoverSchema = z.object({ voucherNo: text(40) }).strict();
export type RecoveryRecover = z.infer<typeof recoveryRecoverSchema>;

export const recoveryWaiveSchema = z.object({ reason: text(500) }).strict();

// --- site assets --------------------------------------------------------------------------------

const custodianFields = {
  custodianType: z.enum(CUSTODIAN_TYPES),
  custodianUserId: uuid.nullish(),
  custodianContractorId: uuid.nullish(),
};

function checkCustodian(v: { custodianType: CustodianType; custodianUserId?: string | null; custodianContractorId?: string | null }, ctx: z.RefinementCtx) {
  if (v.custodianType === "user" && !v.custodianUserId) ctx.addIssue({ code: "custom", path: ["custodianUserId"], message: "Choose the person who holds it" });
  if (v.custodianType === "contractor" && !v.custodianContractorId) ctx.addIssue({ code: "custom", path: ["custodianContractorId"], message: "Choose the contractor who holds it" });
}

export const assetCreateSchema = z
  .object({
    source: z.enum(ASSET_SOURCES),
    /** Physical tag or batch ID painted on the asset; one is given when left blank. */
    tag: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() || null : v), z.string().regex(/^[A-Z0-9][A-Z0-9/-]{0,29}$/, "Tag: letters, digits, / and -, up to 30").nullish()),
    name: text(150),
    category: z.enum(ASSET_CATEGORIES),
    /** The item master entry (required when taken from site stock). */
    itemId: uuid.nullish(),
    makeModel: text(100).nullish(),
    serialNo: text(60).nullish(),
    /** Number of identical pieces under one batch tag (e.g. 20 spades). */
    qty: z.number().int().min(1).max(100000),
    /** Direct entries: total cost (all pieces). From site stock it is the stock value taken out. */
    costPaise: z.number().int().min(0).max(1_000_000_000_00).nullish(),
    acquiredOn: dateSchema,
    purchaseOrderId: uuid.nullish(),
    purchaseBillId: uuid.nullish(),
    /** Bill or invoice number of the purchase, as printed (for assets bought before the ERP). */
    purchaseRef: text(60).nullish(),
    /**
     * Direct entries with no purchase bill linked: the cost is already in 1210 / 1220 (opening
     * balance, or a bill or journal booked to that ledger). Left off, the cost is taken as
     * expensed and a write-off posts nothing.
     */
    costInBooks: z.boolean().nullish(),
    projectId: uuid,
    ...custodianFields,
    notes: text(500).nullish(),
  })
  .strict()
  .superRefine((v, ctx) => {
    checkCustodian(v, ctx);
    if (v.source === "site_stock" && !v.itemId) ctx.addIssue({ code: "custom", path: ["itemId"], message: "Choose the item in site stock" });
    if (v.source === "direct" && (v.costPaise === undefined || v.costPaise === null)) ctx.addIssue({ code: "custom", path: ["costPaise"], message: "Enter what it cost" });
  });
export type AssetCreate = z.infer<typeof assetCreateSchema>;

export const assetPatchSchema = z
  .object({ name: text(150), makeModel: text(100).nullable(), serialNo: text(60).nullable(), purchaseRef: text(60).nullable(), notes: text(500).nullable() })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type AssetPatch = z.infer<typeof assetPatchSchema>;

export const assetTransferSchema = z
  .object({ toProjectId: uuid, date: dateSchema, ...custodianFields, note: text(300).nullish() })
  .strict()
  .superRefine(checkCustodian);
export type AssetTransfer = z.infer<typeof assetTransferSchema>;

export const assetCustodySchema = z
  .object({ date: dateSchema, ...custodianFields, note: text(300).nullish() })
  .strict()
  .superRefine(checkCustodian);
export type AssetCustody = z.infer<typeof assetCustodySchema>;

export const assetConditionSchema = z
  .object({ date: dateSchema, condition: z.enum(["active", "under_repair", "damaged"]), note: text(300) })
  .strict();
export type AssetConditionChange = z.infer<typeof assetConditionSchema>;

/** A physical check-in: what was seen (count, condition) and where the phone was; a photo is attached next. */
export const assetVerificationCreateSchema = z
  .object({
    // Earlier clients omit these. The server always assigns the site from the locked register.
    expectedProjectId: uuid.optional(),
    expectedTransferId: uuid.optional(),
    foundQty: z.number().int().min(0).max(100000),
    condition: z.enum(["active", "under_repair", "damaged"]),
    note: text(300).nullish(),
    lat: z.number().min(-90).max(90).nullish(),
    lng: z.number().min(-180).max(180).nullish(),
    accuracyM: z.number().min(0).max(100000).nullish(),
  })
  .strict()
  .refine((v) => (v.lat == null) === (v.lng == null), { path: ["lat"], message: "Give latitude and longitude together" });
export type AssetVerificationCreate = z.infer<typeof assetVerificationCreateSchema>;

const writeoffFields = {
  assetId: uuid,
  expectedProjectId: uuid.optional(),
  expectedTransferId: uuid.optional(),
  writeoffDate: dateSchema,
  qty: z.number().int().min(1).max(100000),
  reason: z.enum(WRITEOFF_REASONS),
  note: text(500),
  /** The contractor who held it, when the loss is theirs to make good. */
  contractorId: uuid.nullish(),
};
export const assetWriteoffCreateSchema = z.object(writeoffFields).strict();
export type AssetWriteoffCreate = z.infer<typeof assetWriteoffCreateSchema>;
export const assetWriteoffPatchSchema = z
  .object(writeoffFields)
  .omit({ assetId: true, expectedProjectId: true, expectedTransferId: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type AssetWriteoffPatch = z.infer<typeof assetWriteoffPatchSchema>;

/**
 * Capitalisation policy: machinery is always capitalised (Plant & Machinery); a tool is
 * capitalised (Tools & Equipment) when its cost per piece reaches the threshold, otherwise
 * charged to the project (Small Tools Consumed) when taken into use.
 */
export function capitalises(category: AssetCategory, costPaise: number, qty: number, thresholdPaise: number): boolean {
  if (category === "machinery") return true;
  return qty > 0 && costPaise >= thresholdPaise * qty;
}

/** Cost of `part` pieces of a batch costing `costPaise` for `qty` (the rest for the last piece). */
export function partCost(costPaise: number, qty: number, part: number): number {
  if (part >= qty) return costPaise;
  return Math.round((costPaise * part) / qty);
}

/** Days from one ISO date to another (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** The date an asset is next due for a physical check: `intervalDays` after the last one (or after it was acquired). */
export function verificationDueOn(lastVerifiedOn: string | null, acquiredOn: string, intervalDays: number): string {
  const d = new Date(`${lastVerifiedOn ?? acquiredOn}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + intervalDays);
  return d.toISOString().slice(0, 10);
}


// --- hired equipment (Pass 7, 4.2) --------------------------------------------------------------

/** Pass 13, 1.4: a hire may also be charged by the hour (meter readings) or by the trip. */
export const HIRE_RATE_PER = ["day", "month", "hour", "trip"] as const;
export type HireRatePer = (typeof HIRE_RATE_PER)[number];

const hireRate = z.number().int().positive().max(1_000_000_000);

/**
 * A hire recorded at the site or the office. The office may give the rate now; a supervisor
 * never does (the office enters it later). A rate needs its basis, day or month.
 */
export const hireCreateSchema = z
  .object({
    projectId: z.string().uuid(),
    partyId: z.string().uuid(),
    description: z.string().trim().min(2).max(200),
    qty: positiveQtySchema.default("1"),
    ratePaise: hireRate.nullish(),
    ratePer: z.enum(HIRE_RATE_PER).nullish(),
    onHire: dateSchema,
    /** Pass 10, 3.2: when the hire is expected back (optional; supervisors may give it). */
    expectedOffHire: dateSchema.nullish(),
    note: z.string().trim().max(300).nullish(),
  })
  .strict()
  .refine((h) => h.ratePaise == null || h.ratePer != null, { path: ["ratePer"], message: "Say whether the rate is per day or per month" });
export type HireCreate = z.infer<typeof hireCreateSchema>;

export const hireOffSchema = z.object({ offHire: dateSchema }).strict();

/**
 * PATCH /api/equipment-hires/:id (owner or manager): enter or correct the rate, correct the
 * dates, quantity or description, or undo an off-hire (`offHire: null`), with the reason.
 */
export const hirePatchSchema = z
  .object({
    ratePaise: hireRate.optional(),
    ratePer: z.enum(HIRE_RATE_PER).optional(),
    qty: positiveQtySchema.optional(),
    description: z.string().trim().min(2).max(200).optional(),
    onHire: dateSchema.optional(),
    offHire: dateSchema.nullable().optional(),
    /** Pass 10, 3.2: move or clear the expected return date. */
    expectedOffHire: dateSchema.nullable().optional(),
    reason: z.string().trim().min(5, "Say why the hire is corrected (at least 5 letters)").max(300),
  })
  .strict()
  .refine((p) => Object.keys(p).some((k) => k !== "reason"), { message: "Change the rate, a date, the quantity or the description" });
export type HirePatch = z.infer<typeof hirePatchSchema>;

/** POST /api/equipment-hires/:id/bills (office): the part of a posted hire bill that is for this hire (Pass 8, 3.3). */
export const hireBillLinkSchema = z
  .object({
    purchaseBillId: uuid.transform((id) => id.toLowerCase()),
    amountPaise: z.number().int().positive().max(100_000_000_000),
  })
  .strict();
export type HireBillLink = z.infer<typeof hireBillLinkSchema>;

// --- Pass 9, Group 3: issue slips and returns ---------------------------------------------------

const lowerUuid = uuid.transform((id) => id.toLowerCase());

/**
 * POST /api/stock/issue-slips (Pass 9, 3.1): several items issued to work on one slip. Site,
 * date, contractor and work order are chosen once; each line is an item and its quantity, each
 * item once. All lines are saved or none.
 */
export const stockIssueSlipSchema = z
  .object({
    projectId: lowerUuid,
    date: dateSchema,
    contractorId: lowerUuid.nullish(),
    workOrderId: lowerUuid.nullish(),
    note: text(300).nullish(),
    requestId: lowerUuid.optional(),
    expectedOperatorId: lowerUuid.optional(),
    lines: z
      .array(z.object({ itemId: lowerUuid, qty: positiveQtySchema }).strict())
      .min(1, "Add at least one item")
      .max(20, "A slip holds at most 20 items")
      .refine((ls) => new Set(ls.map((l) => l.itemId)).size === ls.length, ERROR_MESSAGES.SLIP_ITEM_TWICE),
  })
  .strict();
export type StockIssueSlip = z.infer<typeof stockIssueSlipSchema>;

/** POST /api/stock/issues/:movementId/return (Pass 9, 3.2): material given back to the site's stock. */
export const stockIssueReturnSchema = z
  .object({
    qty: positiveQtySchema,
    reason: z.string().trim().min(3, "Say why it is returned (at least 3 letters)").max(300),
    date: dateSchema,
    /** Review I-4: one id per return the person means, kept across retries on a poor network. */
    requestId: z.string().uuid().optional(),
    /** Review I-4: the login that opened the dialog; another login is refused. */
    expectedOperatorId: z.string().uuid().optional(),
  })
  .strict();
export type StockIssueReturn = z.infer<typeof stockIssueReturnSchema>;

// --- Pass 11, 3.1 and 3.2: stock and tools owned before the ERP ---------------------------------

/** The list header of opening stock for one site: an item code, the quantity and the rate in rupees. */
export const OPENING_STOCK_IMPORT_HEADER = ["item_code", "qty", "rate"] as const;

/** A row of the opening's site stock section: the item, its quantity on the start date and its rate. */
export const openingStockRefSchema = z
  .object({
    itemId: z.string().uuid(),
    qty: z.string().trim().regex(/^\d{1,11}(\.\d{1,3})?$/, "Enter the quantity, like 50 or 12.5"),
    ratePaise: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
export type OpeningStockRef = z.infer<typeof openingStockRefSchema>;

export const OPENING_STOCK_NOTE = "Material already charged to a client or expensed is not brought back into stock. CA to confirm.";

/** A row of the opening's tools and machines section: what it is, how many, when it was bought and who holds it. */
export const openingAssetRefSchema = z
  .object({
    name: z.string().trim().min(1).max(150),
    category: z.enum(ASSET_CATEGORIES),
    itemId: z.string().uuid().nullish(),
    qty: z.number().int().min(1).max(100000),
    makeModel: z.string().trim().max(100).nullish(),
    serialNo: z.string().trim().max(60).nullish(),
    acquiredOn: dateSchema,
    custodianType: z.enum(CUSTODIAN_TYPES),
    custodianUserId: z.string().uuid().nullish(),
    custodianContractorId: z.string().uuid().nullish(),
  })
  .strict();
export type OpeningAssetRef = z.infer<typeof openingAssetRefSchema>;

export const OPENING_ASSETS_NOTE = "Partners' own tools brought into the firm are capital introduced. Their values: CA to confirm.";

/** A meter reading to one decimal (hours), up to 9,99,99,999.9. */
const meterSchema = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,9}(\.\d)?$/.test(v), "Enter the reading, with at most one decimal");

/**
 * Pass 13, 1.4: POST /api/equipment-hires/:id/meter. A day's meter start and end (a hire by the
 * hour) or its trips (by the trip), never both; idle hours are kept but not taken off.
 */
export const hireMeterSchema = z
  .object({
    date: dateSchema,
    meterStart: meterSchema.nullish(),
    meterEnd: meterSchema.nullish(),
    trips: z.number().int().positive().max(1000).nullish(),
    idleHours: z
      .union([z.string(), z.number()])
      .transform((v) => String(v).trim())
      .refine((v) => /^\d{1,4}(\.\d)?$/.test(v), "Enter the idle hours, with at most one decimal")
      .nullish(),
    note: z.string().trim().max(300).nullish(),
    requestId: z.string().uuid().transform((id) => id.toLowerCase()).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const meter = v.meterStart != null || v.meterEnd != null;
    if (meter && v.trips != null) ctx.addIssue({ code: "custom", path: ["trips"], message: "Enter the meter readings or the trips, not both" });
    else if (meter && (v.meterStart == null || v.meterEnd == null)) ctx.addIssue({ code: "custom", path: [v.meterStart == null ? "meterStart" : "meterEnd"], message: "Enter both readings" });
    else if (!meter && v.trips == null) ctx.addIssue({ code: "custom", path: ["trips"], message: "Enter the meter readings or the trips" });
  });
export type HireMeterInput = z.infer<typeof hireMeterSchema>;
