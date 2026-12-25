import { z } from "zod";
import { computeLine } from "../gst";
import { roundDiv } from "../money";
import { tdsAmount } from "../tds";
import { dateSchema } from "./accounting";
import { CONTRACT_TDS_SECTIONS, MAX_LINE_PAISE } from "./bills";
import { gstinSchema, panSchema } from "./masters";
import { milliToQty, positiveQtySchema, qtyToMilli } from "./procurement";
import { ERROR_MESSAGES } from "../messages";
import { TRADES } from "../trades";

/**
 * Contractors (M8): sq-ft rate and labour-only contracts, rate cards, work orders, the digital
 * measurement book and running-account (RA) bills.
 */

/** Document prefixes: work order register, measurement-book register, RA bill (its journal entry). */
export const WORK_ORDER_PREFIX = "WO";
export const MEASUREMENT_PREFIX = "MB";
export const RA_BILL_PREFIX = "RA";

/** Chart codes the RA bill posting uses. */
export const SUBCONTRACT_ACCOUNT = "5300";
export const CONTRACTOR_RECOVERIES_ACCOUNT = "5310";
export const RETENTION_PAYABLE_ACCOUNT = "2150";
export const CONTRACTOR_ADVANCES_ACCOUNT = "1140";

/** How a contractor is engaged: billed on measured area/quantity, or labour supply only. */
export const CONTRACT_MODELS = ["sqft_rate", "labour_only"] as const;
export type ContractModel = (typeof CONTRACT_MODELS)[number];
export const CONTRACTOR_MODELS = ["sqft_rate", "labour_only", "both"] as const;
export type ContractorModel = (typeof CONTRACTOR_MODELS)[number];

export const CONTRACT_MODEL_LABEL: Record<ContractorModel, string> = {
  sqft_rate: "Sq-ft rate",
  labour_only: "Labour only",
  both: "Sq-ft rate and labour only",
};

/**
 * How a rate item is measured in the book: area = nos × L × B, volume = nos × L × B × H,
 * length (running) = nos × L, count = nos, direct = the quantity as entered (kg, lump sum).
 */
export const MEASURE_TYPES = ["area", "volume", "length", "count", "direct"] as const;
export type MeasureType = (typeof MEASURE_TYPES)[number];

export const MEASURE_TYPE_LABEL: Record<MeasureType, string> = {
  area: "Area (L × B)",
  volume: "Volume (L × B × H)",
  length: "Running length (L)",
  count: "Count (nos)",
  direct: "Direct quantity",
};

/** Dimensions each measure type needs. */
export const MEASURE_DIMENSIONS: Record<MeasureType, ReadonlyArray<"length" | "breadth" | "height" | "qty">> = {
  area: ["length", "breadth"],
  volume: ["length", "breadth", "height"],
  length: ["length"],
  count: [],
  direct: ["qty"],
};

/** Deductions an RA bill can carry besides retention, advance and TDS. */
export const RA_DEDUCTION_KINDS = ["wastage", "excess_material", "penalty", "other"] as const;
export type RaDeductionKind = (typeof RA_DEDUCTION_KINDS)[number];
export const RA_DEDUCTION_LABEL: Record<RaDeductionKind, string> = {
  wastage: "Material wastage",
  excess_material: "Excess material used",
  penalty: "Penalty / delay",
  other: "Other recovery",
};

export const MILESTONE_STATUSES = ["pending", "achieved"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

/** A work order once issued (status posted): open for measurement, or closed. */
export const WORK_STATUSES = ["open", "closed"] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const bps = z.number().int().min(0).max(10000);
const ratePaise = z.number().int().min(1).max(MAX_LINE_PAISE);
const paise = z.number().int().min(0).max(MAX_LINE_PAISE);
const sac = z.string().trim().regex(/^[0-9]{4,8}$/, "SAC must be 4 to 8 digits");

/** Dimension in metres/feet as entered: above zero, up to 3 decimals. */
export const dimensionSchema = positiveQtySchema;

// --- contractor profile ---------------------------------------------------------------------------

export const contractorProfileSchema = z
  .object({
    model: z.enum(CONTRACTOR_MODELS),
    /** Trades the contractor takes, e.g. "Masonry, Plaster". */
    trades: text(200).nullish(),
    /**
     * Pass 12, 4.1: the trades of the trade list this contractor takes. Left out: the saved trades
     * are kept. The typed `trades` text above is kept as it is and never read for these.
     */
    tradeKeys: z.array(z.enum(TRADES)).max(TRADES.length).optional(),
    /** Defaults for new work orders. */
    defaultRetentionBps: bps.default(500),
    tdsSection: z.enum(CONTRACT_TDS_SECTIONS).nullish(),
    notes: text(1000).nullish(),
  })
  .strict();
export type ContractorProfileInput = z.infer<typeof contractorProfileSchema>;

/**
 * A new contractor: the party (type contractor) and its contract profile in one go. The TDS
 * section defaults from the PAN (4th letter P or H: individual/HUF, 194C-IND; else 194C-OTH).
 */
export const contractorCreateSchema = z
  .object({
    name: text(150),
    gstin: gstinSchema.nullish(),
    pan: panSchema.nullish(),
    stateCode: z.string().regex(/^[0-9]{2}$/, "State code must be 2 digits").nullish(),
    phone: z.string().trim().regex(/^\+?\d{10,15}$/, "Phone must be 10 to 15 digits").nullish(),
    address: text(500).nullish(),
    trade: text(80).nullish(),
    profile: contractorProfileSchema,
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.gstin && c.stateCode && c.gstin.slice(0, 2) !== c.stateCode) {
      ctx.addIssue({ code: "custom", path: ["gstin"], message: "GSTIN state does not match state code" });
    }
  });
export type ContractorCreate = z.infer<typeof contractorCreateSchema>;

/** TDS section under 194C from a PAN: individuals and HUFs (4th letter P or H) pay 1%, others 2%. */
export function tdsSectionForPan(pan: string | null | undefined): (typeof CONTRACT_TDS_SECTIONS)[number] | null {
  if (!pan || pan.length < 4) return null;
  return pan[3] === "P" || pan[3] === "H" ? "194C-IND" : "194C-OTH";
}

// --- material norms (used by the DPR alignment and as a default on rate items) ---------------------

export const normFields = {
  /** E.g. "Internal plaster 12 mm, 1:6". */
  name: text(150),
  /** Unit of the work the norm is per, e.g. sqft, sqm, cum. */
  activityUom: text(20),
  itemId: uuid,
  /** Material per one unit of work, e.g. 0.13 (bags of cement per sqft). */
  qtyPerUnit: positiveQtySchema,
  /** Variance beyond this share (percent) is flagged. */
  tolerancePct: z.number().min(0).max(100).default(10),
  active: z.boolean().optional(),
};
export const normCreateSchema = z.object(normFields).strict();
export type NormCreate = z.infer<typeof normCreateSchema>;
export const normPatchSchema = z
  .object(normFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type NormPatch = z.infer<typeof normPatchSchema>;

// --- rate cards -----------------------------------------------------------------------------------

export const rateItemSchema = z
  .object({
    /** Existing item id when editing a card; new items have none. */
    id: uuid.nullish(),
    description: text(300),
    uom: text(20),
    measureType: z.enum(MEASURE_TYPES),
    ratePaise,
    gstBps: bps,
    sac: sac.nullish(),
    /** Default material norm for this kind of work. */
    normId: uuid.nullish(),
    active: z.boolean().default(true),
    /** Pass 12, 4.1: the trade of the work, from the trade list. */
    trade: z.enum(TRADES).nullish(),
  })
  .strict();
export type RateItemInput = z.infer<typeof rateItemSchema>;

const rateCardFields = {
  contractorId: uuid,
  title: text(150),
  validFrom: dateSchema,
  notes: text(1000).nullish(),
  items: z.array(rateItemSchema).min(1, "A rate card needs at least one item").max(300),
};
export const rateCardCreateSchema = z.object(rateCardFields).strict();
export type RateCardCreate = z.infer<typeof rateCardCreateSchema>;
export const rateCardPatchSchema = z
  .object({ title: rateCardFields.title, validFrom: rateCardFields.validFrom, notes: rateCardFields.notes, items: rateCardFields.items, active: z.boolean() })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type RateCardPatch = z.infer<typeof rateCardPatchSchema>;

// --- work orders ----------------------------------------------------------------------------------

export const woItemSchema = z
  .object({
    /** The rate-card item this scope line is priced from. */
    rateItemId: uuid,
    /** Defaults to the rate item's description. */
    description: text(300).nullish(),
    /** Estimated contract quantity. */
    qty: positiveQtySchema,
    /** Defaults to the card's rate; a different rate is an override the owner must accept. */
    ratePaise: ratePaise.nullish(),
    /** Pass 12, 4.2: the works job line this item does (an owner or a manager links it). */
    jobLineId: uuid.nullish(),
    /** Pass 12, 4.2: why his rate is above our cost on the line. */
    overCostReason: z.string().trim().min(5, "Say why in 5 to 300 characters").max(300).nullish(),
  })
  .strict();
export type WoItemInput = z.infer<typeof woItemSchema>;

export const milestoneSchema = z
  .object({
    name: text(150),
    dueDate: dateSchema.nullish(),
    /** Share of the contract value this stage stands for (informational; billing is by measurement). */
    shareBps: bps.nullish(),
  })
  .strict();

const woFields = {
  contractorId: uuid,
  projectId: uuid,
  rateCardId: uuid,
  contractModel: z.enum(CONTRACT_MODELS),
  title: text(200),
  scope: text(4000).nullish(),
  woDate: dateSchema,
  startDate: dateSchema.nullish(),
  endDate: dateSchema.nullish(),
  retentionBps: bps,
  /** Mobilisation advance agreed (paid by a payment voucher to 1140), recovered from RA bills. */
  advancePaise: paise.default(0),
  /** Share of each bill's gross recovered against the advance until it is cleared. */
  advanceRecoveryBps: bps.default(0),
  tdsSection: z.enum(CONTRACT_TDS_SECTIONS).nullish(),
  terms: text(4000).nullish(),
  items: z.array(woItemSchema).min(1, "A work order needs at least one scope item").max(200),
  milestones: z.array(milestoneSchema).max(50).default([]),
};

const woRules = (w: { startDate?: string | null; endDate?: string | null; woDate?: string; advancePaise?: number; advanceRecoveryBps?: number }, ctx: z.RefinementCtx) => {
  if (w.startDate && w.endDate && w.endDate < w.startDate) {
    ctx.addIssue({ code: "custom", path: ["endDate"], message: "End date cannot be before the start date" });
  }
  if ((w.advancePaise ?? 0) > 0 && !w.advanceRecoveryBps) {
    ctx.addIssue({ code: "custom", path: ["advanceRecoveryBps"], message: "Set how much of each bill recovers the advance" });
  }
};

export const woCreateSchema = z.object(woFields).strict().superRefine(woRules);
export type WoCreate = z.infer<typeof woCreateSchema>;
export const woPatchSchema = z
  .object(woFields)
  .omit({ contractorId: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type WoPatch = z.infer<typeof woPatchSchema>;

/**
 * POST /api/work-orders/:id/close. Pass 10, 3.3: with an advance or a recovery outstanding, the
 * owner gives the exact figure outstanding as `acknowledgePaise`.
 */
export const woCloseSchema = z.object({ reason: text(500), acknowledgePaise: z.number().int().min(0).max(100_000_000_000).optional() }).strict();
export const milestoneAchieveSchema = z.object({ achievedOn: dateSchema, note: text(500).nullish() }).strict();

// --- measurement book -----------------------------------------------------------------------------

export const mbLineSchema = z
  .object({
    woItemId: uuid,
    /** Block / floor / room, e.g. "Block A, 2nd floor, Bedroom 1". */
    location: text(150).nullish(),
    description: text(300).nullish(),
    /** Number of like members; 1 by default. */
    nos: positiveQtySchema.default("1"),
    length: dimensionSchema.nullish(),
    breadth: dimensionSchema.nullish(),
    height: dimensionSchema.nullish(),
    /** Direct-quantity items only. */
    qty: positiveQtySchema.nullish(),
    /** An opening or other deduction: counted negative. */
    deduction: z.boolean().default(false),
  })
  .strict();
export type MbLineInput = z.infer<typeof mbLineSchema>;

const mbFields = {
  workOrderId: uuid,
  mbDate: dateSchema,
  notes: text(1000).nullish(),
  lines: z.array(mbLineSchema).min(1, "Record at least one measurement").max(300),
};
export const mbCreateSchema = z.object(mbFields).strict();
export type MbCreate = z.infer<typeof mbCreateSchema>;
export const mbPatchSchema = z
  .object(mbFields)
  .omit({ workOrderId: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type MbPatch = z.infer<typeof mbPatchSchema>;

const DIM_LABEL = { length: "length", breadth: "breadth", height: "height", qty: "quantity" } as const;

type MeasureLine = { nos?: string | null; length?: string | null; breadth?: string | null; height?: string | null; qty?: string | null; deduction?: boolean };

/**
 * The dimensions a row is measured by. An area takes any two of length, breadth and height
 * (a floor is L × B, a wall L × H); the other types take theirs from MEASURE_DIMENSIONS.
 * Throws a RangeError saying what is missing.
 */
export function measureDimensions(measureType: MeasureType, l: MeasureLine): Array<"length" | "breadth" | "height" | "qty"> {
  if (measureType === "area") {
    const given = (["length", "breadth", "height"] as const).filter((d) => !!l[d]);
    if (given.length === 3) throw new RangeError("An area takes two dimensions: clear the breadth or the height");
    if (given.length < 2) throw new RangeError(l.length ? "Enter the breadth (or the height, for a wall)" : "Enter the length");
    return [...given];
  }
  const need = MEASURE_DIMENSIONS[measureType];
  for (const d of need) {
    if (!l[d]) throw new RangeError(`Enter the ${DIM_LABEL[d]}`);
  }
  return [...need];
}

/**
 * Quantity of one measurement row, exactly, as a 3-decimal string (negative for a deduction):
 * the product of nos and the row's dimensions (measureDimensions), rounded half up to 3
 * decimals once at the end. Throws a RangeError naming a missing dimension.
 */
export function measuredQty(measureType: MeasureType, l: MeasureLine): string {
  const need = measureDimensions(measureType, l);
  let milli: bigint;
  if (measureType === "direct") {
    milli = qtyToMilli(l.qty!);
  } else {
    const factors = [l.nos ?? "1", ...need.map((d) => l[d]!)].map(qtyToMilli);
    let product = 1n;
    for (const f of factors) product *= f;
    const scale = 1000n ** BigInt(factors.length - 1);
    milli = (2n * product + scale) / (2n * scale);
  }
  return milliToQty(l.deduction ? -milli : milli);
}

// --- RA bills -------------------------------------------------------------------------------------

export const raDeductionSchema = z
  .object({
    kind: z.enum(RA_DEDUCTION_KINDS),
    reason: text(300),
    amountPaise: z.number().int().min(1).max(MAX_LINE_PAISE),
    /**
     * An open contractor recovery from site stock (GET /api/wastage/recoverable): the line then
     * deducts that recovery in full (kind and amount follow it) and posting the bill marks it recovered.
     */
    recoveryId: uuid.nullish(),
  })
  .strict();
export type RaDeduction = z.infer<typeof raDeductionSchema>;

const raFields = {
  workOrderId: uuid,
  billDate: dateSchema,
  /** Pass 11, 3.8: the day the books take the bill; blank is the bill date (the first open day when its month is locked). */
  postingDate: dateSchema.nullish(),
  /** The contractor's own bill / tax invoice number, if they gave one. */
  contractorBillNo: text(50).nullish(),
  /** Defaults to the work order's recovery share, capped at what is outstanding. */
  advanceRecoveryPaise: paise.nullish(),
  deductions: z.array(raDeductionSchema).max(30).default([]),
  notes: text(1000).nullish(),
};
export const raBillCreateSchema = z.object(raFields).strict();
export type RaBillCreate = z.infer<typeof raBillCreateSchema>;
export const raBillPatchSchema = z
  .object(raFields)
  .omit({ workOrderId: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type RaBillPatch = z.infer<typeof raBillPatchSchema>;

export interface RaLineAmounts {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export interface RaTotals {
  grossPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  roundOffPaise: number;
  /** Gross + GST, rounded to the rupee: the bill value. */
  totalPaise: number;
  retentionPaise: number;
  tdsPaise: number;
  advanceRecoveryPaise: number;
  deductionsPaise: number;
  /** What the contractor is owed for this bill. */
  netPayablePaise: number;
}

/**
 * RA bill amounts: each line is this bill's quantity × rate with GST (none when the contractor
 * is not GST-registered); the total is rounded to the rupee; retention (on gross, half up),
 * TDS (194C on gross, excluding GST), the advance recovery and other deductions come off it.
 */
export function raBillAmounts(
  lines: ReadonlyArray<{ qty: string; ratePaise: number; gstBps: number }>,
  opts: { interState: boolean; gstRegistered: boolean; retentionBps: number; tdsBps: number; advanceRecoveryPaise: number; deductionsPaise: number },
): { lines: RaLineAmounts[]; totals: RaTotals } {
  const out = lines.map((l) =>
    computeLine({ qty: l.qty, ratePaise: l.ratePaise, gstBps: opts.gstRegistered ? l.gstBps : 0, interState: opts.interState }),
  );
  let gross = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  for (const l of out) {
    gross += l.taxablePaise;
    cgst += l.cgstPaise;
    sgst += l.sgstPaise;
    igst += l.igstPaise;
  }
  const raw = gross + cgst + sgst + igst;
  const total = roundDiv(BigInt(raw), 100n) * 100;
  const retention = roundDiv(BigInt(gross) * BigInt(opts.retentionBps), 10000n);
  const tds = opts.tdsBps ? tdsAmount(gross, opts.tdsBps) : 0;
  return {
    lines: out,
    totals: {
      grossPaise: gross,
      cgstPaise: cgst,
      sgstPaise: sgst,
      igstPaise: igst,
      roundOffPaise: total - raw,
      totalPaise: total,
      retentionPaise: retention,
      tdsPaise: tds,
      advanceRecoveryPaise: opts.advanceRecoveryPaise,
      deductionsPaise: opts.deductionsPaise,
      netPayablePaise: total - retention - tds - opts.advanceRecoveryPaise - opts.deductionsPaise,
    },
  };
}

/** Default advance recovery on a bill: the recovery share of gross, capped at what is outstanding (never negative). */
export function defaultAdvanceRecovery(grossPaise: number, recoveryBps: number, outstandingPaise: number): number {
  if (outstandingPaise <= 0 || recoveryBps <= 0) return 0;
  return Math.min(outstandingPaise, roundDiv(BigInt(grossPaise) * BigInt(recoveryBps), 10000n));
}

// --- work order variation (Pass 7, 4.3) -----------------------------------------------------------

/**
 * One line of a variation: a new quantity for an item already on the order (`woItemId`), or a new
 * item from the order's rate card (`rateItemId`, with an optional description and agreed rate).
 */
export const woVariationLineSchema = z
  .object({
    woItemId: uuid.optional(),
    rateItemId: uuid.optional(),
    description: text(300).optional(),
    qty: positiveQtySchema,
    ratePaise: z.number().int().positive().max(MAX_LINE_PAISE).optional(),
  })
  .strict()
  .refine((l) => !!l.woItemId !== !!l.rateItemId, { message: "Choose an item on the order, or a new item from the rate card" });
export type WoVariationLine = z.infer<typeof woVariationLineSchema>;

export const woVariationCreateSchema = z
  .object({
    reason: z.string().trim().min(5, "Say why the order changes, in a few words").max(500),
    lines: z.array(woVariationLineSchema).min(1).max(50),
  })
  .strict()
  .refine((v) => new Set(v.lines.map((l) => l.woItemId ?? l.rateItemId)).size === v.lines.length, { path: ["lines"], message: "Each item can be on one line" });
export type WoVariationCreate = z.infer<typeof woVariationCreateSchema>;

// --- Pass 8, 3.6: retention held and due for release ----------------------------------------------

/** One contractor's retention on one site: what is held and when it falls due (GET /api/contracts/retention-held). */
export interface RetentionHeldRow {
  partyId: string;
  partyName: string;
  projectId: string;
  projectCode: string;
  heldPaise: number;
  /** Review M-6: already in a release (payment voucher) waiting for approval. */
  waitingPaise: number;
  /** Every one of the contractor's issued orders on the site is closed. */
  allOrdersClosed: boolean;
  /** The day (IST) the last of those orders closed. */
  lastClosedOn: string | null;
  /** The latest defect liability end of the site's issued handovers. */
  dlpEndsOn: string | null;
  /** Null while an order is open; then the later of the last closing and the DLP end. */
  dueOn: string | null;
  openSnags: number;
  openDlpTickets: number;
}

/** POST /api/contracts/retention-held/release: drafts the payment voucher (Dr 2150 party and site, Cr cash or bank). */
export const retentionReleaseSchema = z
  .object({
    partyId: z.string().uuid(),
    projectId: z.string().uuid(),
    date: dateSchema,
    cashBankAccountId: z.string().uuid(),
    amountPaise: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    instrumentRef: z.string().trim().min(1).max(40).nullish(),
    reason: z.string().trim().max(300).nullish(),
  })
  .strict();
export type RetentionRelease = z.infer<typeof retentionReleaseSchema>;

/** Shortest reason accepted for releasing while the contractor has open snags or defect tickets here. */
export const RELEASE_REASON_MIN = 5;

/** Pass 9, 3.5: the 1% construction cess per project. A status only; nothing is posted. */
export const CESS_STATUSES = ["applies", "exempt", "ca_to_confirm"] as const;
export type CessStatus = (typeof CESS_STATUSES)[number];
export const CESS_STATUS_LABEL: Record<CessStatus, string> = {
  applies: "Applies",
  exempt: "Exempt",
  ca_to_confirm: "CA to confirm",
};
export const CESS_NOTE =
  "Code on Social Security 2020, section 100. Own house up to ₹50 lakh and works with under ten workers are outside it. CA to confirm.";

/** PUT /api/projects/:id/cess (owner). An exempt project needs a reason (422 CESS_EXEMPT_REASON). */
export const projectCessSchema = z
  .object({
    status: z.enum(CESS_STATUSES),
    reason: z.string().trim().max(300).nullish(),
  })
  .strict();
export type ProjectCessInput = z.infer<typeof projectCessSchema>;

/** GET /api/projects/:id/cess (office). */
export interface ProjectCess {
  projectId: string;
  status: CessStatus;
  reason: string | null;
  rateBps: number;
  /** Posted expense (5xxx) debits less credits tagged to the project. */
  costToDatePaise: number;
  /** round(cost × rate / 10,000); null when exempt. */
  estimatePaise: number | null;
  updatedAt: string | null;
  updatedByName: string | null;
}

// --- Pass 11, 3.3: a rate card copied from another contractor's, or brought in from a list -----

/** The list header of a rate card's lines: rate in rupees, GST as a percentage. */
export const RATE_CARD_IMPORT_HEADER = ["description", "uom", "measure_type", "rate", "gst_pct", "sac"] as const;

/** A copy of a card for another contractor (or the same one); `name` is the new card's title. */
export const rateCardCopySchema = z
  .object({ contractorId: uuid, name: text(150).nullish(), requestId: z.string().uuid() })
  .strict();
export type RateCardCopy = z.infer<typeof rateCardCopySchema>;

/** A new card from a list: the card's head, the list and the request id the screen holds. */
export const rateCardImportSchema = z
  .object({
    contractorId: uuid,
    title: text(150),
    validFrom: dateSchema.optional(),
    notes: text(1000).nullish(),
    csv: z.string().min(1).max(500_000),
    createAnyway: z.array(z.number().int().min(1)).max(500).optional(),
    requestId: z.string().uuid(),
  })
  .strict();
export type RateCardImport = z.infer<typeof rateCardImportSchema>;

// --- Pass 11, 3.4: work done and settled before the ERP ------------------------------------------

export const workBeforeErpSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            woItemId: uuid,
            qty: positiveQtySchema,
            /** Paid for it before the ERP (for the record; nothing posts). */
            settledPaise: paise,
            /** TDS already deducted on it, for the year's total. CA to confirm. */
            tdsPaise: paise.optional(),
          })
          .strict()
          .refine((l) => (l.tdsPaise ?? 0) <= l.settledPaise, { message: ERROR_MESSAGES.BEFORE_ERP_TDS_MORE, path: ["tdsPaise"] }),
      )
      .min(1, "Enter at least one line")
      .max(300),
    statementDocumentId: uuid,
    note: text(500).nullish(),
  })
  .strict();
export type WorkBeforeErp = z.infer<typeof workBeforeErpSchema>;

/** Shown with the TDS of work settled before the ERP. */
export const WORK_BEFORE_ERP_NOTE = "Work settled before the ERP is never billed, and nothing posts for it: the money is in the opening balances. Its TDS counts in the year's total only. CA to confirm.";

// --- Pass 12, 4.2: a work order from a works job's lines ------------------------------------------

/** One ticked job line: his rate card item, the quantity, and his rate when it differs from the card. */
export const woFromJobLineSchema = z
  .object({
    jobLineId: uuid,
    rateItemId: uuid,
    qty: positiveQtySchema,
    ratePaise: ratePaise.nullish(),
    overCostReason: z.string().trim().min(5, "Say why in 5 to 300 characters").max(300).nullish(),
  })
  .strict();

/** POST /api/bookings/:id/work-order: the work order's own fields, with the job's lines in place of items. */
export const woFromJobSchema = z
  .object({
    contractorId: uuid,
    /** Left out: the card of the items picked (they must all be on one card). */
    rateCardId: uuid.nullish(),
    contractModel: z.enum(CONTRACT_MODELS),
    title: text(200),
    scope: text(4000).nullish(),
    woDate: dateSchema,
    startDate: dateSchema.nullish(),
    endDate: dateSchema.nullish(),
    retentionBps: bps,
    advancePaise: paise.default(0),
    advanceRecoveryBps: bps.default(0),
    tdsSection: z.enum(CONTRACT_TDS_SECTIONS).nullish(),
    terms: text(4000).nullish(),
    lines: z.array(woFromJobLineSchema).min(1, "Tick at least one line of the job").max(200),
  })
  .strict()
  .superRefine(woRules);
export type WoFromJob = z.infer<typeof woFromJobSchema>;

/** POST /api/work-orders/:id/copy-job-measurement. */
export const copyJobMeasurementSchema = z.object({ jobMeasurementId: uuid }).strict();

// --- Pass 12, 4.3: an opening contractor advance applied to a work order ---------------------------

/** POST /api/work-orders/:id/opening-advance. `recoveryBps` is used when the order's own share is 0 (10% when left out). */
export const openingAdvanceApplySchema = z
  .object({
    openingRowId: uuid,
    amountPaise: z.number().int().min(1).max(MAX_LINE_PAISE),
    recoveryBps: z.number().int().min(1).max(10000).optional(),
  })
  .strict();
export type OpeningAdvanceApply = z.infer<typeof openingAdvanceApplySchema>;
/** The recovery share offered when the order has none of its own. */
export const OPENING_ADVANCE_DEFAULT_RECOVERY_BPS = 1000;

/** Pass 12, 4.4: POST /api/parties/:id/pay-bills, one payment for several of the party's bills. */
export const payBillsSchema = z
  .object({
    date: dateSchema,
    cashBankAccountId: uuid,
    instrumentRef: z.string().trim().min(1).max(40).nullish(),
    bills: z
      .array(z.object({ kind: z.enum(["ra_bill", "purchase_bill"]), id: uuid, amountPaise: z.number().int().min(1).max(MAX_LINE_PAISE) }).strict())
      .min(1)
      .max(50)
      .refine((b) => new Set(b.map((x) => `${x.kind}:${x.id}`)).size === b.length, { message: "Each bill once" }),
    requestId: uuid,
  })
  .strict();
export type PayBills = z.infer<typeof payBillsSchema>;
/** What the pay dialog says when the ticked bills skip an older open bill. */
export const PAY_BILLS_OLDER_FIRST_NOTE = "Older bills stay first in the books: this payment settles the oldest open bill first.";
