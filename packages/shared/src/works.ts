import { z } from "zod";
import { dateSchema } from "./schemas/accounting";
import { mbLineSchema, type MeasureType } from "./schemas/contracts";
import { TRADE_LABEL, TRADE_UNIT_LABEL, type Trade, type TradeUnit } from "./trades";
import { areaValuePaise, gstOn, rupeesText, WHATSAPP_TEXT_LIMIT } from "./sales";

/**
 * Pass 12: running a trade works job. A works booking keeps its own copy of the quoted lines (the
 * job's lines, 1.1); the client's measurement book (1.4), the supervisor's Job screen (1.6) and
 * later groups' bills, extras and costs work on them. Later groups add their constants and schemas
 * at the end of this file.
 */

/** Where a job line came from: the quotation at booking, or an agreed extra (3.1). */
export const JOB_LINE_SOURCES = ["quoted", "extra"] as const;
export type JobLineSource = (typeof JOB_LINE_SOURCES)[number];

/**
 * How a line in each unit is measured, with the contract book's `measuredQty`: an area is any two
 * of length, breadth and height (a wall L × H, a floor L × B), a volume all three, a running length
 * the length, a count the number, and weight or a lump sum a direct quantity.
 */
export const MEASURE_TYPE_OF_UNIT: Record<TradeUnit, MeasureType> = {
  sqft: "area",
  sqm: "area",
  cum: "volume",
  cft: "volume",
  rft: "length",
  rmt: "length",
  nos: "count",
  point: "count",
  kg: "direct",
  mt: "direct",
  lump_sum: "direct",
};

/** A job line as the API returns it to the office. Our cost only to roles that see cost. */
export interface JobLine {
  id: string;
  lineNo: number;
  source: JobLineSource;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  qty: string;
  /** The quantity agreed: the line's quantity, plus agreed changes (3.1). */
  agreedQty: string;
  ratePaise: number;
  costRatePaise: number | null;
  sac: string | null;
  gstBps: number | null;
  amountPaise: number;
  quotationLineId: string | null;
  extraLineId: string | null;
}

// --- 1.2: length, breadth and height on a quoted line -----------------------------------------

/**
 * One measurement row: the contract book's row (its rules and messages) without the description,
 * with the place ("Hall, north wall") in place of the location.
 */
export const measureRowSchema = mbLineSchema
  .omit({ woItemId: true, description: true, location: true })
  .extend({ place: z.string().trim().min(1).max(150).nullish() })
  .strict();
export type MeasureRowInput = z.infer<typeof measureRowSchema>;

/** A measurement row as the API returns it: dimensions as entered, the signed quantity it gives. */
export interface MeasureRow {
  rowNo: number;
  place: string | null;
  nos: string;
  length: string | null;
  breadth: string | null;
  height: string | null;
  /** Negative for a deduction. */
  qty: string;
  deduction: boolean;
}

// --- 1.4: the client's measurement book against the job's lines -------------------------------

/** A verified sheet's number: JM/{fy}/{seq}. */
export const JOB_MEASUREMENT_PREFIX = "JM";

const uuid = z.string().uuid();

/** One row of a client's measurement sheet: a measurement row on one of the job's lines. */
export const jobMeasureRowSchema = measureRowSchema.extend({ jobLineId: uuid }).strict();
export type JobMeasureRowInput = z.infer<typeof jobMeasureRowSchema>;

const jobMeasurementFields = {
  measuredOn: dateSchema,
  note: z.string().trim().min(1).max(1000).nullish(),
  rows: z.array(jobMeasureRowSchema).min(1, "Record at least one measurement").max(300, "Up to 300 rows on one sheet"),
};

/** POST /api/job-measurements. A phone may send it twice: the request id returns the first sheet. */
export const jobMeasurementCreateSchema = z.object({ bookingId: uuid, ...jobMeasurementFields, requestId: uuid }).strict();
export type JobMeasurementCreate = z.infer<typeof jobMeasurementCreateSchema>;

/** PATCH /api/job-measurements/:id (the maker, while a draft); `rows` replaces all rows. */
export const jobMeasurementPatchSchema = z
  .object(jobMeasurementFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type JobMeasurementPatch = z.infer<typeof jobMeasurementPatchSchema>;

// --- 1.5: the measurement sheet the client signs -----------------------------------------------

/** POST /api/job-measurements/:id/signed-copy: the client's signed sheet, filed in Documents. */
export const jobMeasurementSignedCopySchema = z.object({ documentId: uuid }).strict();
export type JobMeasurementSignedCopy = z.infer<typeof jobMeasurementSignedCopySchema>;

// --- 2.1: works stages read from the site's records, and how the job is billed -----------------

/**
 * What finishes a works booking's stage on site: the booking itself, the first day of work (an
 * attendance row, a verified client measurement or a daily report sent in), or every job line
 * measured to its agreed quantity. A stage with none is matched by name, as before.
 */
export const WORKS_STAGE_TRIGGERS = ["on_booking", "start_of_work", "all_measured"] as const;
export type WorksTrigger = (typeof WORKS_STAGE_TRIGGERS)[number];
export const WORKS_TRIGGER_LABEL: Record<WorksTrigger, string> = {
  on_booking: "On booking",
  start_of_work: "On the first day of work (attendance, measurement or daily report)",
  all_measured: "When every line is measured",
};
/** A stage with one of these triggers is an advance: demanded as a stage even when the job is billed by measurement. */
export const ADVANCE_TRIGGERS: readonly WorksTrigger[] = ["on_booking", "start_of_work"];

/** How a works booking is billed: its payment stages, or running bills from the measurement (2.2). */
export const BILLING_MODES = ["stages", "measurement"] as const;
export type BillingMode = (typeof BILLING_MODES)[number];
export const BILLING_MODE_LABEL: Record<BillingMode, string> = { stages: "by stages", measurement: "by measurement" };

/** PUT /api/bookings/:id/stages/:stageId/works-trigger: null goes back to the name match. */
export const worksTriggerSchema = z.object({ trigger: z.enum(WORKS_STAGE_TRIGGERS).nullable() }).strict();
/** PUT /api/bookings/:id/billing-mode. */
export const billingModeSchema = z.object({ mode: z.enum(BILLING_MODES) }).strict();

// --- 2.2: the running bill, from what was measured, at the quoted rates -----------------------

/** POST /api/bookings/:id/running-bills. No `lines` bills every measured quantity not yet billed. */
export const runningBillCreateSchema = z
  .object({
    billDate: dateSchema,
    lines: z
      .array(z.object({ jobLineId: uuid, qty: z.string().regex(/^\d{1,11}(\.\d{1,3})?$/, "Enter a quantity, up to 3 decimals") }).strict())
      .min(1)
      .max(300)
      .refine((ls) => new Set(ls.map((l) => l.jobLineId.toLowerCase())).size === ls.length, "Each line once")
      .optional(),
    unsignedReason: z.string().trim().max(300).nullish(),
    requestId: uuid,
  })
  .strict();
export type RunningBillCreate = z.infer<typeof runningBillCreateSchema>;

/**
 * A works bill's amounts: each line's quantity at its rate, and the advance recovered in the same
 * proportion as the advance bears to the contract value (never more than is left to recover, never
 * more than the bill), split over the lines by amount with the remainder on the largest line.
 */
export function worksBillAmounts(input: {
  lines: ReadonlyArray<{ qty: string; ratePaise: number }>;
  advanceBilledPaise: number;
  advanceRecoveredPaise: number;
  agreementValuePaise: number;
}): { lines: Array<{ amountPaise: number; recoveredPaise: number; taxablePaise: number }>; grossPaise: number; recoveredPaise: number; taxablePaise: number } {
  const amounts = input.lines.map((l) => areaValuePaise(l.qty, l.ratePaise));
  const gross = amounts.reduce((s, a) => s + a, 0);
  const left = Math.max(0, input.advanceBilledPaise - input.advanceRecoveredPaise);
  const share = input.agreementValuePaise > 0 ? Math.round((gross * input.advanceBilledPaise) / input.agreementValuePaise) : 0;
  const recovered = Math.max(0, Math.min(left, share, gross));
  const parts = splitByAmount(amounts, recovered);
  return {
    lines: amounts.map((a, i) => ({ amountPaise: a, recoveredPaise: parts[i]!, taxablePaise: a - parts[i]! })),
    grossPaise: gross,
    recoveredPaise: recovered,
    taxablePaise: gross - recovered,
  };
}

/**
 * `total` split over `amounts` in proportion, rounded down, with the remainder on the largest amount
 * (then the next), never past an amount itself. `total` must not exceed the sum of the amounts.
 */
export function splitByAmount(amounts: readonly number[], total: number): number[] {
  const sum = amounts.reduce((s, a) => s + a, 0);
  const parts = amounts.map((a) => (sum > 0 ? Math.floor((total * a) / sum) : 0));
  let rest = total - parts.reduce((s, p) => s + p, 0);
  for (const i of amounts.map((_, i) => i).sort((a, b) => amounts[b]! - amounts[a]!)) {
    if (rest <= 0) break;
    const add = Math.min(amounts[i]! - parts[i]!, rest);
    parts[i]! += add;
    rest -= add;
  }
  return parts;
}

/** Pass 12, 2.3: one row of an invoice's tax summary. */
export interface TaxSummaryRow {
  sac: string;
  gstBps: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

/**
 * Pass 12, 2.3: an invoice's tax by SAC and rate, one row for each pair, in SAC order and then by
 * rate. The invoice print shows it under the lines when there is more than one row. SAC codes and
 * rates: CA to confirm.
 */
export function taxSummary(lines: ReadonlyArray<{ sac: string; gstBps: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }>): TaxSummaryRow[] {
  const rows = new Map<string, TaxSummaryRow>();
  for (const l of lines) {
    const key = `${l.sac}|${l.gstBps}`;
    const r = rows.get(key) ?? { sac: l.sac, gstBps: l.gstBps, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 };
    r.taxablePaise += l.taxablePaise;
    r.cgstPaise += l.cgstPaise;
    r.sgstPaise += l.sgstPaise;
    r.igstPaise += l.igstPaise;
    r.totalPaise += l.taxablePaise + l.cgstPaise + l.sgstPaise + l.igstPaise;
    rows.set(key, r);
  }
  return [...rows.values()].sort((a, b) => (a.sac === b.sac ? a.gstBps - b.gstBps : a.sac < b.sac ? -1 : 1));
}

/** Pass 12, 2.4: saving the final account by trade: each job line's final quantity, before signing. */
export const worksFinalAccountSaveSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            jobLineId: uuid,
            finalQty: z.string().trim().regex(/^\d{1,11}(\.\d{1,3})?$/, "Enter a quantity, up to 3 decimals"),
            note: z.string().trim().max(300).nullish(),
          })
          .strict(),
      )
      .max(300)
      .refine((ls) => new Set(ls.map((l) => l.jobLineId.toLowerCase())).size === ls.length, "Each line once"),
    note: z.string().trim().max(500).nullish(),
    expectedUpdatedAt: z.string().datetime().optional(),
  })
  .strict();
export type WorksFinalAccountSave = z.infer<typeof worksFinalAccountSaveSchema>;

/** Pass 12, 2.4: the money of a final account by trade, as the screen, the print and signing show it. */
export interface WorksFinalMoney {
  /** The lines at their final quantities and rates. */
  linesValuePaise: number;
  /** Agreed extras that have no job line. */
  extrasPaise: number;
  /** Agreed credits. */
  creditsPaise: number;
  beforeGstPaise: number;
  gstBps: number;
  gstPaise: number;
  /**
   * Review I-3: invoices round to the rupee, line by line. What the invoices raised and still to raise
   * come to, less value before GST and GST; zero when nothing is rounded.
   */
  roundOffPaise: number;
  /** What the client owes in all: the invoices raised and the ones still to raise, as they round. */
  totalPaise: number;
  /** Posted bills and demands, less posted credit notes, before GST. */
  billedTaxablePaise: number;
  /** Before GST: above zero, a final bill is due; below zero, a credit. */
  toBillPaise: number;
  receivedPaise: number;
  /** Total less received: above zero, the client owes it; below zero, a refund is due. */
  balancePaise: number;
}

/** Pass 12, 2.4: the final account's money from its lines and what was billed and received. GST at the booking's one rate (CA to confirm). */
export function worksFinalFigures(input: {
  /** `amountPaise`, when given, is the line's value (re-review N-2: what its bills carry, plus the rest at the rate). */
  lines: ReadonlyArray<{ finalQty: string; ratePaise: number; amountPaise?: number }>;
  extrasPaise: number;
  creditsPaise: number;
  gstBps: number;
  billedTaxablePaise: number;
  receivedPaise: number;
  /** Review I-3: the posted invoices' totals (with their round-off) less posted credit notes, and demands before the ERP. */
  billedTotalPaise?: number;
  /** Review I-3: the totals of the invoices (or, below zero, credit notes) still to raise for `toBillPaise`, as they will round. */
  toBillTotalPaise?: number;
}): WorksFinalMoney {
  const linesValuePaise = input.lines.reduce((s, l) => s + (l.amountPaise ?? areaValuePaise(l.finalQty, l.ratePaise)), 0);
  const beforeGstPaise = linesValuePaise + input.extrasPaise - input.creditsPaise;
  const { gstPaise } = gstOn(Math.max(0, beforeGstPaise), input.gstBps);
  const exact = beforeGstPaise + gstPaise;
  const totalPaise = input.billedTotalPaise === undefined || input.toBillTotalPaise === undefined ? exact : input.billedTotalPaise + input.toBillTotalPaise;
  return {
    linesValuePaise,
    extrasPaise: input.extrasPaise,
    creditsPaise: input.creditsPaise,
    beforeGstPaise,
    gstBps: input.gstBps,
    gstPaise,
    roundOffPaise: totalPaise - exact,
    totalPaise,
    billedTaxablePaise: input.billedTaxablePaise,
    toBillPaise: beforeGstPaise - input.billedTaxablePaise,
    receivedPaise: input.receivedPaise,
    balancePaise: totalPaise - input.receivedPaise,
  };
}

/**
 * Pass 12, 2.6: a works project's name from the client's surname and its trades: "Sharma: painting,
 * flooring". Each trade's label up to " and ", in lower case (acronyms kept), up to three, then
 * "and n more". Text in brackets after the name is left out.
 */
export function worksProjectName(clientName: string, trades: readonly Trade[]): string {
  const surname = clientName.replace(/\([^)]*\)/g, " ").trim().split(/\s+/).at(-1) || clientName.trim();
  const word = (t: Trade) => TRADE_LABEL[t].split(" and ")[0]!.split(" ").map((w) => (/^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase())).join(" ");
  const names = [...new Set(trades)].map(word);
  const shown = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
  return shown ? `${surname}: ${shown}` : surname;
}

// --- Pass 12, Group 3 ------------------------------------------------------------------------------

/** 3.1: one line of an extra by quantity, as the office and the client see it (our cost only for owner and manager). */
export interface ExtraLine {
  id: string;
  lineNo: number;
  tradeRateId: string | null;
  reducesJobLineId: string | null;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  /** Negative for a reduction. */
  qty: string;
  ratePaise: number;
  /** The list's selling rate when the line was added; null for a typed line. */
  listRatePaise: number | null;
  costRatePaise?: number | null;
  sac: string | null;
  gstBps: number | null;
  /** Negative for a reduction. */
  amountPaise: number;
}

const qtyWords = (qty: string) => Number(qty).toLocaleString("en-IN", { maximumFractionDigits: 3 });

/** "Vitrified tile flooring: 20 sq ft at ₹45 = ₹900", or "Less Interior paint: 50 sq ft at ₹12 = −₹600". */
export function extraLineText(l: Pick<ExtraLine, "description" | "unit" | "qty" | "ratePaise" | "amountPaise">): string {
  const less = Number(l.qty) < 0;
  const qty = qtyWords(String(Math.abs(Number(l.qty))));
  // A reduction typed as "Less painting ..." is not read as "Less Less painting".
  const prefix = less && !/^less\b/i.test(l.description.trim()) ? "Less " : "";
  return `${prefix}${l.description}: ${qty} ${TRADE_UNIT_LABEL[l.unit]} at ${rupeesText(l.ratePaise)} = ${less ? "−" : ""}${rupeesText(Math.abs(l.amountPaise))}`;
}

/**
 * 3.1: the WhatsApp text of an extra by quantity: each line's unit, quantity and rate, then the
 * total. No cost or margin. Cut at the WhatsApp limit with "…and N more" lines.
 */
export function extraLinesShareText(e: { clientName: string; description: string; amountPaise: number; lines: ReadonlyArray<Pick<ExtraLine, "description" | "unit" | "qty" | "ratePaise" | "amountPaise">> }): string {
  const head = `Dear ${e.clientName}, as discussed: ${e.description}.`;
  const tail = `Extra cost ${rupeesText(e.amountPaise)} + GST. Please reply YES to confirm. – Aghora Buildcon`;
  const rows = e.lines.map((l, i) => `${i + 1}. ${extraLineText(l)}`);
  const shown: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const rest = rows.length - i - 1;
    const more = rest > 0 ? `\n…and ${rest} more` : "";
    const candidate = [head, ...shown, rows[i]!].join("\n") + more + "\n" + tail;
    if (candidate.length > WHATSAPP_TEXT_LIMIT) {
      return [head, ...shown, `…and ${rows.length - i} more`, tail].join("\n");
    }
    shown.push(rows[i]!);
  }
  return [head, ...shown, tail].join("\n");
}

// --- Pass 12, 3.6: a material list from the job ---------------------------------------------------

/** The norms of a list line (norms.manage). An empty list clears them. */
export const tradeRateNormsSchema = z
  .object({ normIds: z.array(z.string().uuid()).max(20) })
  .strict()
  .refine((b) => new Set(b.normIds.map((x) => x.toLowerCase())).size === b.normIds.length, "Each norm can appear once");
export type TradeRateNorms = z.infer<typeof tradeRateNormsSchema>;

/** Draft indent from the job's material list. The same request id again returns the first draft. */
export const materialListIndentSchema = z
  .object({ requiredBy: dateSchema, note: z.string().trim().max(500).nullish(), requestId: z.string().uuid().optional() })
  .strict();
export type MaterialListIndent = z.infer<typeof materialListIndentSchema>;

/** A job line's place on the material list: its norms, a list line with none, or a typed line. */
export type MaterialListStatus = "norms" | "no_norm" | "typed";
export const MATERIAL_LIST_STATUS_TEXT: Record<MaterialListStatus, string> = {
  norms: "From its norms",
  no_norm: "No norm",
  typed: "Typed line: no norm",
};

/** A norm kept on a list line of another unit: the office checks the figure. */
export const normUnitWarning = (normUnit: string, lineUnit: TradeUnit) =>
  `The norm is per ${normUnit}; this line is per ${TRADE_UNIT_LABEL[lineUnit]}. Check the figure.`;

/** The norm's activity unit read as a trade unit ("sq ft", "sqft", "Sq.Ft"), or null. */
export function normTradeUnit(activityUom: string): TradeUnit | null {
  const t = activityUom.trim().toLowerCase().replace(/\./g, " ").replace(/\s+/g, " ").trim();
  const keys = Object.keys(TRADE_UNIT_LABEL) as TradeUnit[];
  return keys.find((k) => k === t || k === t.replace(/ /g, "") || TRADE_UNIT_LABEL[k].toLowerCase() === t) ?? null;
}

/** The material list's note on the indent it drafts. */
export const MATERIAL_LIST_INDENT_NOTE = (bookingNo: string) => `Drafted from the material list of job ${bookingNo}. Check the quantities before submitting.`;

// --- Pass 12, 3.9: material the client supplies ---------------------------------------------------

export const CLIENT_MATERIAL_KINDS = ["received", "used", "returned", "broken"] as const;
export type ClientMaterialKind = (typeof CLIENT_MATERIAL_KINDS)[number];
export const CLIENT_MATERIAL_KIND_LABEL: Record<ClientMaterialKind, string> = {
  received: "Received",
  used: "Used",
  returned: "Returned to the client",
  broken: "Broken",
};
/** Shown beside the client's material: it carries no value here. */
export const CLIENT_MATERIAL_TAX_NOTE = "The value of the client's material in the tax value of the work: CA to confirm.";

/** One move of the client's material (grn.create, with access to the site). Retry-safe by request id. */
export const clientMaterialMoveSchema = z
  .object({
    material: z.string().trim().min(2, "Name the material").max(120),
    unit: z.string().trim().min(1, "Give the unit").max(20),
    movedOn: dateSchema,
    kind: z.enum(CLIENT_MATERIAL_KINDS),
    qty: z
      .string()
      .trim()
      .regex(/^\d{1,11}(\.\d{1,3})?$/, "Enter the quantity")
      .refine((q) => Number(q) > 0, "Enter the quantity"),
    photoDocumentId: z.string().uuid().nullish(),
    note: z.string().trim().max(300).nullish(),
    requestId: z.string().uuid().optional(),
  })
  .strict();
export type ClientMaterialMove = z.infer<typeof clientMaterialMoveSchema>;

// --- Group 4, 4.1: contractors by trade -----------------------------------------------------------

/** Words in a rate card item's description that suggest its trade, first match wins. A suggestion only: the user confirms it. */
const TRADE_WORDS: ReadonlyArray<[RegExp, Trade]> = [
  [/anti[- ]?termite/i, "anti_termite"],
  [/water ?proof/i, "waterproofing"],
  [/false ceiling|gypsum|cornice/i, "false_ceiling"],
  [/putty|\bpop\b|punning/i, "putty_pop"],
  [/paint|emulsion|enamel|primer|distemper/i, "painting"],
  [/plaster/i, "plaster"],
  [/brick|block masonry|aac/i, "brickwork"],
  [/tile|tiling|flooring|dado|skirting/i, "flooring_tiling"],
  [/granite|marble|kota|stone/i, "stone_work"],
  [/excavat|backfill|earth|murrum/i, "earthwork"],
  [/\bpcc\b/i, "pcc"],
  [/\brcc\b|concrete|slab/i, "rcc"],
  [/steel|reinforcement|bar bending/i, "steel"],
  [/shutter|formwork/i, "shuttering"],
  [/door|window|upvc/i, "doors_windows"],
  [/plumb|cpvc|drainage|pipe/i, "plumbing"],
  [/sanitary|wc\b|wash ?basin/i, "sanitary"],
  [/electric|wiring|switch|mcb/i, "electrical"],
  [/grill|gate|railing|fabricat/i, "fabrication"],
  [/kitchen|platform/i, "kitchen"],
  [/demoli|dismantl|removing/i, "demolition"],
];

/** The trade a description suggests, or null. */
export function suggestTrade(description: string): Trade | null {
  for (const [re, trade] of TRADE_WORDS) if (re.test(description)) return trade;
  return null;
}

// --- Group 4, 4.2: his rate beside our cost, in the line's unit -----------------------------------

/** A contractor's typed unit read as a unit of the trade list ("sq m", "Sqm", "SQM" → sqm), or null. */
export function unitOf(uom: string): TradeUnit | null {
  const k = uom.toLowerCase().replace(/[\s.]/g, "");
  const map: Record<string, TradeUnit> = {
    sqft: "sqft", sft: "sqft", sf: "sqft", sqm: "sqm", sqmt: "sqm", m2: "sqm",
    cum: "cum", cumt: "cum", m3: "cum", cft: "cft", cuft: "cft",
    rft: "rft", ft: "rft", rmt: "rmt", rm: "rmt", m: "rmt", mtr: "rmt",
    nos: "nos", no: "nos", each: "nos", point: "point", points: "point", pt: "point",
    kg: "kg", kgs: "kg", mt: "mt", tonne: "mt", ton: "mt", lumpsum: "lump_sum", ls: "lump_sum", job: "lump_sum",
  };
  return map[k] ?? null;
}

/** Size of each unit in the smallest unit of its kind; units of one kind convert into each other. */
const UNIT_SIZE: Partial<Record<TradeUnit, [string, number]>> = {
  sqft: ["area", 1], sqm: ["area", 10.7639104],
  cft: ["volume", 1], cum: ["volume", 35.3146667],
  rft: ["length", 1], rmt: ["length", 3.2808399],
  kg: ["weight", 1], mt: ["weight", 1000],
};

/**
 * A rate per `from` as a rate per `to` (rounded paise), or null when the two cannot be compared:
 * a different kind of unit, or a unit not known. The same unit compares as it is.
 */
export function ratePerUnit(ratePaise: number, from: TradeUnit, to: TradeUnit): number | null {
  if (from === to) return ratePaise;
  const a = UNIT_SIZE[from], b = UNIT_SIZE[to];
  if (!a || !b || a[0] !== b[0]) return null;
  return Math.round((ratePaise * b[1]) / a[1]);
}

/** Pass 12, 4.7: the words of one job's money (`GET /api/bookings/:id/money`). */
export const JOB_MONEY_TEXT = {
  /** Before the ledger figure on the total row. */
  matchesBooks: "Matches the books:",
  /** Cost of a project with more than one live booking. */
  shared: "Shared, not split",
  /** The cost tagged to trades is more than the books hold for the project. */
  overTagged: "Cannot check: tagged cost is more than the books",
  /** A line with no cost rate: its estimated margin. */
  cannotCheck: "Cannot check",
  /** A trade's margin while the job runs (the final account not signed). */
  soFar: "actual so far",
  notAssigned: "Not assigned",
} as const;

/**
 * Pass 12, 4.8: a works job's status, read from records and never set by hand (the first that
 * applies): Closed (its project is closed), Settled (final account signed, its bill or credit notes
 * posted, nothing left to pay), Awaiting payment (signed, a balance left), Finished, not billed
 * (every line measured to its agreed quantity, the final account not signed), else Running.
 */
export const JOB_STATUSES = ["running", "finished_not_billed", "awaiting_payment", "settled", "closed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  running: "Running",
  finished_not_billed: "Finished, not billed",
  awaiting_payment: "Awaiting payment",
  settled: "Settled",
  closed: "Closed",
};

/**
 * Pass 12, 4.9: design 12, "Works jobs" (docs/research/dashboards/pass-12.md). The next thing to do
 * on a job, the first that applies, in this order.
 */
export const WORKS_NEXT = ["assign_supervisor", "measure", "bill", "collect", "pay_labour", "final_account", "close_project", "nothing_due"] as const;
export type WorksNext = (typeof WORKS_NEXT)[number];
export const WORKS_NEXT_LABEL: Record<WorksNext, string> = {
  assign_supervisor: "Assign a supervisor",
  measure: "Measure",
  bill: "Bill",
  collect: "Collect",
  pay_labour: "Pay labour",
  final_account: "Final account",
  close_project: "Close the project",
  nothing_due: "Nothing due",
};

/** "Interior paint 900 of 1,450 sq ft": a supervisor's line on design 12, with no money. */
export const jobLineProgressText = (l: { description: string; measuredQty: string; agreedQty: string; unit: TradeUnit }) =>
  `${l.description} ${qtyWords(l.measuredQty)} of ${qtyWords(l.agreedQty)} ${TRADE_UNIT_LABEL[l.unit]}`;

/** The words of design 12. */
export const WORKS_BOARD_TEXT = {
  title: "Works jobs",
  myJobs: "My jobs",
  empty: "No trade works jobs yet",
  askOffice: "Ask the office",
  notYet: "Not yet",
  cannotCheck: "Cannot check",
  /** A figure whose read failed: that cell, with Retry. */
  failed: "Cannot check: this figure could not be read. Retry.",
  noCostRate: "Cannot check: a line has no cost rate",
  shared: "Cannot check: shared, not split",
  overQuoted: "over quoted: add an extra",
  estimate: "estimate",
  actual: "actual",
  waiting: (n: number) => (n === 1 ? "1 accepted works quotation waits to be booked" : `${n} accepted works quotations wait to be booked`),
  leavesOut: (n: number) => (n === 1 ? "Leaves out 1 job it could not check" : `Leaves out ${n} jobs it could not check`),
  /** The limits written on the screen. */
  limits: [
    "Quoted and measured are before GST; billed and to collect are with GST.",
    "A demand can be net of a client credit, so Billed can be below the stage amount.",
    "Received includes tax the client deducted.",
    "Cost is only what has been posted: unpaid wages and unbilled labour are not in it.",
    "Cost by trade is only as good as the trades recorded on issues, attendance and cash buys; the rest is Not assigned.",
    "If a project holds more than one live booking, its cost reads Shared, not split.",
  ],
} as const;
