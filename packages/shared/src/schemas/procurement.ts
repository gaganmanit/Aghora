import { z } from "zod";
import { MAX_LINE_PAISE, purchaseBillAmounts, type DocAmounts } from "./bills";
import { dateSchema } from "./accounting";
import { parseCsv } from "../bankcsv";

/** Document prefixes of the procurement series (gapless per FY, like the ledger's). */
export const INDENT_PREFIX = "IND";
export const PURCHASE_ORDER_PREFIX = "PO";
export const GRN_PREFIX = "GRN";
/** Journal entries for site stock (GRN receipts and issues to work). */
export const STOCK_ENTRY_PREFIX = "ST";

export const ITEM_CATEGORIES = ["material", "tool", "machinery", "consumable"] as const;
export type ItemCategory = (typeof ITEM_CATEGORIES)[number];

export const VERIFICATION_STATUSES = ["unverified", "verified", "rejected"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export const VERIFICATION_OUTCOMES = ["verified", "rejected"] as const;

export const STOCK_MOVEMENT_TYPES = ["GRN_IN", "ISSUE", "WASTAGE", "TRANSFER_IN", "TRANSFER_OUT", "ADJUSTMENT", "OPENING"] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

/** A purchase order's receiving state once issued (status `posted`). */
export const PO_RECEIPT_STATUSES = ["open", "partial", "received", "short_closed"] as const;
export type PoReceiptStatus = (typeof PO_RECEIPT_STATUSES)[number];

/** Chart codes the procurement postings use. */
export const SITE_STOCK_ACCOUNT = "1195";
export const GOODS_RECEIVED_NOT_BILLED_ACCOUNT = "2170";
export const MATERIALS_ACCOUNT = "5100";

// --- quantities --------------------------------------------------------------------------------

const QTY_RE = /^(-?)(\d{1,11})(?:\.(\d{1,3}))?$/;

/** "12.5" → 12500n (thousandths of a unit); signed. Throws on anything else. */
export function qtyToMilli(qty: string): bigint {
  const m = QTY_RE.exec(qty.trim());
  if (!m) throw new RangeError(`invalid quantity: "${qty}"`);
  const v = BigInt(m[2]!) * 1000n + BigInt((m[3] ?? "").padEnd(3, "0"));
  return m[1] ? -v : v;
}

/** Aggregate width covers a 64-bit row count of valid quantities, with bounded input to BigInt. */
const AGGREGATE_QTY_RE = /^(\d{1,31})(?:\.(\d{1,3}))?$/;
export const aggregateQtySchema = z.string().trim().regex(AGGREGATE_QTY_RE, 'Allocation must be zero or more with up to 31 digits and 3 decimals');

export function aggregateQtyToMilli(qty: string): bigint {
  const match = AGGREGATE_QTY_RE.exec(qty.trim());
  if (!match) throw new RangeError('Invalid aggregate quantity');
  return BigInt(match[1]!) * 1000n + BigInt((match[2] ?? '').padEnd(3, '0'));
}

/** 12500n → "12.500" (always 3 decimals, as numeric(14,3) stores it). */
export function milliToQty(milli: bigint): string {
  const neg = milli < 0n;
  const abs = neg ? -milli : milli;
  return `${neg && abs !== 0n ? "-" : ""}${abs / 1000n}.${String(abs % 1000n).padStart(3, "0")}`;
}

/** qty (thousandths) × rate, in paise, rounded half away from zero. */
export function qtyValuePaise(milli: bigint, ratePaise: number): number {
  const n = milli * BigInt(ratePaise);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const v = Number((2n * abs + 1000n) / 2000n);
  return neg ? -v : v;
}

/** "12.500" → "12.5", "10.000" → "10". */
export function trimQty(qty: string): string {
  return qty.includes(".") ? qty.replace(/\.?0+$/, "") : qty;
}

/** Quantity above zero as a decimal string with up to 3 decimals; plain numbers are accepted. */
export const positiveQtySchema = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : v),
  z
    .string()
    .trim()
    .regex(/^\d{1,11}(\.\d{1,3})?$/, "Quantity must be a number with up to 3 decimals")
    .refine((q) => Number(q) > 0, "Quantity must be above zero"),
);

/** Quantity of zero or more. */
export const nonNegativeQtySchema = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : v),
  z.string().trim().regex(/^\d{1,11}(\.\d{1,3})?$/, "Quantity must be a number with up to 3 decimals"),
);

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const bps = z.number().int().min(0).max(10000);
const hsnSac = z.string().trim().regex(/^[0-9]{4,8}$/, "HSN/SAC must be 4 to 8 digits");

// --- item master ---------------------------------------------------------------------------------

const itemFields = {
  /** Short code, e.g. "CEM-OPC53". Stored upper case. */
  code: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
    z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,29}$/, "Code: letters, digits and dashes, up to 30"),
  ),
  name: text(150),
  category: z.enum(ITEM_CATEGORIES),
  /** Unit of measure, e.g. bag, kg, cft, brass, nos, sqft. */
  uom: text(20),
  hsnSac: hsnSac.nullish(),
  /** GST rate in basis points; must be one of setting `gst.rates`. */
  gstBps: bps,
  /** Site stock at or under this level is flagged as low (per project). */
  reorderLevel: nonNegativeQtySchema.nullish(),
  active: z.boolean().optional(),
  /** Pass 13, 1.6: deliveries of it ask for brand, batch and a test certificate (or why none). */
  needsCertificate: z.boolean().optional(),
};

export const itemCreateSchema = z
  .object({
    ...itemFields,
    /** Create even though an item with nearly the same name exists (after ITEM_POSSIBLE_DUPLICATE). */
    confirmDuplicate: z.boolean().optional(),
  })
  .strict();

/**
 * An item name as compared for likely duplicates: lower case, "&" as "and", punctuation and
 * all spaces removed, "kgs" as "kg". "PPC cement, 50 kg" and "PPC Cement 50kg" are the same.
 */
export function normaliseItemName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, "")
    .replace(/kgs/g, "kg");
}
export type ItemCreate = z.infer<typeof itemCreateSchema>;

export const itemPatchSchema = z
  .object(itemFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type ItemPatch = z.infer<typeof itemPatchSchema>;

// --- vendor-item rates ---------------------------------------------------------------------------

const vendorItemFields = {
  vendorId: uuid,
  itemId: uuid,
  /** Agreed base rate per unit, before GST. */
  ratePaise: z.number().int().min(1).max(MAX_LINE_PAISE),
  gstBps: bps,
  /** 1 = preferred vendor for the item. */
  preferredRank: z.number().int().min(1).max(99),
  validFrom: dateSchema,
  active: z.boolean().optional(),
};

export const vendorItemCreateSchema = z.object(vendorItemFields).strict();
export type VendorItemCreate = z.infer<typeof vendorItemCreateSchema>;

export const vendorItemPatchSchema = z
  .object({
    ratePaise: vendorItemFields.ratePaise,
    gstBps: vendorItemFields.gstBps,
    preferredRank: vendorItemFields.preferredRank,
    validFrom: vendorItemFields.validFrom,
    active: z.boolean(),
  })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type VendorItemPatch = z.infer<typeof vendorItemPatchSchema>;

// --- vendor verification -------------------------------------------------------------------------

/** A verification visit: the outcome, a note, and where the phone was (photos are attached to it). */
export const vendorVerificationCreateSchema = z
  .object({
    expectedVerificationRevision: z.string().uuid().optional(),
    outcome: z.enum(VERIFICATION_OUTCOMES),
    note: text(500).nullish(),
    lat: z.number().min(-90).max(90).nullish(),
    lng: z.number().min(-180).max(180).nullish(),
    accuracyM: z.number().min(0).max(100000).nullish(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.lat == null) !== (v.lng == null)) {
      ctx.addIssue({ code: "custom", path: ["lat"], message: "Give latitude and longitude together" });
    }
    if (v.outcome === "rejected" && !v.note) {
      ctx.addIssue({ code: "custom", path: ["note"], message: "Say why the vendor is rejected" });
    }
  });
export type VendorVerificationCreate = z.infer<typeof vendorVerificationCreateSchema>;

// --- indents -------------------------------------------------------------------------------------

export const indentLineSchema = z
  .object({ itemId: uuid, qty: positiveQtySchema, note: text(200).nullish() })
  .strict();

const indentFields = {
  projectId: uuid,
  requiredBy: dateSchema,
  note: text(500).nullish(),
  lines: z.array(indentLineSchema).min(1, "An indent needs at least one item").max(100),
};

export const indentCreateSchema = z.object(indentFields).strict();
export type IndentCreate = z.infer<typeof indentCreateSchema>;

export const indentPatchSchema = z
  .object(indentFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type IndentPatch = z.infer<typeof indentPatchSchema>;

// --- purchase orders -----------------------------------------------------------------------------

export const poLineSchema = z
  .object({
    itemId: uuid,
    /** Defaults to the item's name. */
    description: text(300).nullish(),
    qty: positiveQtySchema,
    ratePaise: z.number().int().min(1).max(MAX_LINE_PAISE),
    gstBps: bps,
    /** The indent line this order line fills, if any. */
    indentLineId: uuid.nullish(),
    /** Indent allocation observed by this editor. Old callers may omit it. */
    expectedOrderedQty: aggregateQtySchema.optional(),
  })
  .strict()
  .superRefine((line, ctx) => {
    if (line.expectedOrderedQty !== undefined && !line.indentLineId)
      ctx.addIssue({ code: 'custom', path: ['expectedOrderedQty'], message: 'Choose the indent line whose allocation was reviewed' });
  });
export type PoLine = z.infer<typeof poLineSchema>;

const poFields = {
  vendorId: uuid,
  projectId: uuid,
  poDate: dateSchema,
  expectedDate: dateSchema.nullish(),
  /** Delivery, payment and other terms printed on the order. */
  terms: text(2000).nullish(),
  notes: text(500).nullish(),
  lines: z.array(poLineSchema).min(1, "An order needs at least one line").max(200),
};

export const poCreateSchema = z
  /** Pass 9, 1.5: `fromGrnId` is the delivery recorded without an order that this order is made from. */
  .object({ ...poFields, fromGrnId: uuid.optional() })
  .strict()
  .refine((p) => !p.expectedDate || p.expectedDate >= p.poDate, { path: ["expectedDate"], message: "Expected date cannot be before the order date" });
export type PoCreate = z.infer<typeof poCreateSchema>;

// The saved version the editor opened. Optional: older tabs send none and keep the earlier behaviour.
export const poPatchSchema = z
  .object({ ...poFields, expectedUpdatedAt: z.string().datetime().optional() })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).some((key) => key !== "expectedUpdatedAt"), "Nothing to update");
export type PoPatch = z.infer<typeof poPatchSchema>;

export const poShortCloseSchema = z.object({ reason: text(500) }).strict();

/**
 * Line taxes and totals of a purchase order (rounded to the rupee, no TDS). Inter-state =
 * the vendor's state differs from the place of supply, the project site's state (goods
 * are delivered there).
 */
export function poAmounts(lines: ReadonlyArray<{ qty: string; ratePaise: number; gstBps: number }>, opts: { interState: boolean }): DocAmounts {
  return purchaseBillAmounts(lines, { interState: opts.interState, tdsBps: 0 });
}

// --- GRN and issues ------------------------------------------------------------------------------

export const grnLineSchema = z
  .object({
    poLineId: uuid,
    /** Quantity that arrived, including any rejected. */
    receivedQty: nonNegativeQtySchema,
    /** Of what arrived, refused as short, damaged or below spec. */
    rejectedQty: nonNegativeQtySchema.default("0"),
    rejectReason: text(200).nullish(),
  })
  .strict()
  .superRefine((l, ctx) => {
    if (qtyToMilli(l.rejectedQty) > qtyToMilli(l.receivedQty)) {
      ctx.addIssue({ code: "custom", path: ["rejectedQty"], message: "Rejected cannot be more than received" });
    }
    if (qtyToMilli(l.rejectedQty) > 0n && !l.rejectReason) {
      ctx.addIssue({ code: "custom", path: ["rejectReason"], message: "Say why it was rejected" });
    }
  });
export type GrnLine = z.infer<typeof grnLineSchema>;

const grnFields = {
  purchaseOrderId: uuid,
  grnDate: dateSchema,
  challanNo: text(50).nullish(),
  vehicleNo: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.string().min(1).max(20)).nullish(),
  notes: text(500).nullish(),
  lines: z.array(grnLineSchema).min(1).max(200),
};

export const grnCreateSchema = z
  .object({ ...grnFields, requestId: uuid.optional() })
  .strict()
  .refine((g) => g.lines.some((l) => qtyToMilli(l.receivedQty) > 0n), { path: ["lines"], message: "Enter the quantity received of at least one item" });
export type GrnCreate = z.infer<typeof grnCreateSchema>;

export const grnPatchSchema = z
  .object(grnFields)
  .omit({ purchaseOrderId: true })
  .partial()
  .extend({ expectedGrnDate: dateSchema.optional() })
  .strict()
  .refine((p) => Object.keys(p).some((key) => key !== "expectedGrnDate"), "Nothing to update");
export type GrnPatch = z.infer<typeof grnPatchSchema>;

/**
 * Pass 9, 1.5: a delivery recorded at site with no order (sand, aggregate, bricks ordered on a
 * call). It saves as a draft waiting for the office's order; no rate is asked.
 */
export const grnWithoutOrderSchema = z
  .object({
    withoutOrder: z.literal(true),
    projectId: uuid,
    vendorId: uuid,
    grnDate: dateSchema,
    challanNo: text(50).nullish(),
    vehicleNo: grnFields.vehicleNo,
    notes: text(500).nullish(),
    lines: z
      .array(z.object({ itemId: uuid, qtyReceived: positiveQtySchema }).strict())
      .min(1, "Add at least one item")
      .max(50)
      .refine((ls) => new Set(ls.map((l) => l.itemId)).size === ls.length, "Each item can appear once"),
    /** Review I-4: one id per delivery the person means, kept across retries on a poor network. */
    requestId: z.string().uuid().optional(),
    /** Review I-4: the login that opened the form; another login is refused. */
    expectedOperatorId: z.string().uuid().optional(),
  })
  .strict();
export type GrnWithoutOrder = z.infer<typeof grnWithoutOrderSchema>;

export const stockIssueSchema = z
  .object({
    projectId: uuid.transform((id) => id.toLowerCase()),
    itemId: uuid.transform((id) => id.toLowerCase()),
    date: dateSchema,
    qty: positiveQtySchema,
    note: text(300).nullish(),
    /** The labour contractor given the material (one with an open work order on the site); absent or null is direct work. */
    contractorId: uuid.transform((id) => id.toLowerCase()).nullish(),
    /**
     * The contractor's open work order on the site the material is for (Pass 8, 3.1). Filled in
     * when the contractor has exactly one; required when they have more.
     */
    workOrderId: uuid.transform((id) => id.toLowerCase()).nullish(),
    requestId: uuid.transform((id) => id.toLowerCase()).optional(),
    expectedOperatorId: uuid.transform((id) => id.toLowerCase()).optional(),
    /**
     * Pass 12, 3.7: the works job's trade the material is for (a TRADES key); absent or null is
     * "Not assigned". The API refuses a trade that is not on the site's job (TRADE_NOT_ON_JOB).
     */
    trade: z.string().trim().min(1).max(40).nullish(),
  })
  .strict();
export type StockIssue = z.infer<typeof stockIssueSchema>;

// --- 3-way match ---------------------------------------------------------------------------------

export const MATCH_STATUSES = ["matched", "qty_mismatch", "rate_mismatch"] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

/**
 * One PO line against what was received and billed. Qty mismatch: billed so far (all live
 * bills, this one included) is more than accepted at site by over `tolerancePct`. Rate
 * mismatch: the bill's rate or GST rate differs from the order's by over `tolerancePct`
 * (the GST rate must match exactly). Quantity is judged first.
 */
export function matchLine(l: {
  receivedQty: string;
  billedQty: string;
  poRatePaise: number;
  billRatePaise: number;
  poGstBps: number;
  billGstBps: number;
  tolerancePct: number;
}): { status: MatchStatus; qtyOk: boolean; rateOk: boolean } {
  const tolBps = BigInt(Math.round(l.tolerancePct * 100));
  const received = qtyToMilli(l.receivedQty);
  const billed = aggregateQtyToMilli(l.billedQty);
  const qtyOk = billed * 10000n <= received * (10000n + tolBps);
  const diff = BigInt(Math.abs(l.billRatePaise - l.poRatePaise));
  const rateOk = diff * 10000n <= BigInt(l.poRatePaise) * tolBps && l.poGstBps === l.billGstBps;
  return { status: !qtyOk ? "qty_mismatch" : !rateOk ? "rate_mismatch" : "matched", qtyOk, rateOk };
}

/** Whether accepting `acceptedMilli` more keeps a line within ordered × (1 + tolerance). */
export function withinOrder(orderedMilli: bigint, alreadyMilli: bigint, acceptedMilli: bigint, tolerancePct: number): boolean {
  const tolBps = BigInt(Math.round(tolerancePct * 100));
  return (alreadyMilli + acceptedMilli) * 10000n <= orderedMilli * (10000n + tolBps);
}

// --- Pass 9, 1.10: add items from a list ----------------------------------------------------------

/** The list's header, in this order. */
export const ITEM_IMPORT_HEADER = ["code", "name", "category", "uom", "hsn", "gst_pct"] as const;
export const ITEM_IMPORT_MAX_ROWS = 500;

export const itemImportSchema = z
  .object({
    /** CSV text with the header `code,name,category,uom,hsn,gst_pct`. */
    csv: z.string().min(1, "Paste the list or choose the file").max(500_000),
    /** Row numbers (1 = first item) to add even though a similar name exists. */
    createAnyway: z.array(z.number().int().min(1).max(ITEM_IMPORT_MAX_ROWS)).max(ITEM_IMPORT_MAX_ROWS).optional(),
  })
  .strict();
export type ItemImport = z.infer<typeof itemImportSchema>;

/** One row of the list as read: the item to create, or what is wrong with it. */
export interface ItemImportRow {
  row: number;
  code: string;
  name: string;
  item?: z.infer<typeof itemCreateSchema>;
  error?: string;
}

/** Text a spreadsheet would run as a formula (the same guard as csvCell, on the way in). */
export const CSV_FORMULA_RE = /^[\t\r\n]|^\s*[=+\-@]/;
const FORMULA_RE = CSV_FORMULA_RE;

/**
 * Reads the item list. Header problems refuse the whole list; each row is checked on its own
 * (code, name, category, unit, HSN, GST %), and a cell that starts like a spreadsheet formula
 * is an error. Codes repeated in the list are errors on the later rows. GST rates and what is
 * already in the item master are checked by the API.
 */
export function readItemList(csv: string): { error?: string; rows: ItemImportRow[] } {
  const all = parseCsv(csv);
  const head = (all[0] ?? []).map((h) => h.trim().toLowerCase());
  if (ITEM_IMPORT_HEADER.some((h, i) => head[i] !== h)) return { error: `The first line must be ${ITEM_IMPORT_HEADER.join(",")}`, rows: [] };
  const body = all.slice(1);
  if (body.length === 0) return { error: "The list has no items", rows: [] };
  if (body.length > ITEM_IMPORT_MAX_ROWS) return { error: `Up to ${ITEM_IMPORT_MAX_ROWS} items at a time`, rows: [] };
  const seen = new Set<string>();
  return {
    rows: body.map((cells, i) => {
      const [code = "", name = "", category = "", uom = "", hsn = "", gst = ""] = cells.map((c) => c.trim());
      const row = { row: i + 1, code: code.toUpperCase(), name };
      if (cells.some((c) => FORMULA_RE.test(c) && !/^-?\d+(\.\d+)?$/.test(c.trim()))) return { ...row, error: "A cell starts like a spreadsheet formula (=, +, - or @). Remove that character." };
      if (!/^\d+(\.\d{1,2})?$/.test(gst)) return { ...row, error: "Enter GST as a percentage, like 18" };
      const parsed = itemCreateSchema.safeParse({ code, name, category: category.toLowerCase(), uom, hsnSac: hsn || null, gstBps: Math.round(Number(gst) * 100) });
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        const field = String(issue.path[0] ?? "");
        const label: Record<string, string> = { code: "Code", name: "Name", category: "Category", uom: "Unit", hsnSac: "HSN", gstBps: "GST" };
        const message = field === "category" ? `Category must be one of ${ITEM_CATEGORIES.join(", ")}` : `${label[field] ?? field}: ${issue.message}`;
        return { ...row, error: message };
      }
      if (seen.has(parsed.data.code)) return { ...row, error: "This code is already in this list" };
      seen.add(parsed.data.code);
      const { confirmDuplicate: _c, ...item } = parsed.data;
      return { ...row, item };
    }),
  };
}

/** Pass 13, 1.3: a site's own reorder level for an item (office). */
export const itemSiteLevelSchema = z
  .object({ reorderLevel: nonNegativeQtySchema, reorderQty: positiveQtySchema.nullish() })
  .strict();
export type ItemSiteLevelInput = z.infer<typeof itemSiteLevelSchema>;

/**
 * Pass 13, 1.6: PUT /api/grns/:id/lines/:lineNo/quality, on a draft delivery. Brand, grade, batch
 * or week, and the certificate photo (a file on this delivery) or why there is none.
 */
export const grnLineQualitySchema = z
  .object({
    brand: text(80).nullish(),
    grade: text(40).nullish(),
    batch: text(80).nullish(),
    certificateFileId: uuid.nullish(),
    noCertificateReason: text(300).nullish(),
  })
  .strict();
export type GrnLineQuality = z.infer<typeof grnLineQualitySchema>;
