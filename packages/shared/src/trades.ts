import { z } from "zod";
import { readCsvList } from "./imports";
import { ERROR_MESSAGES } from "./messages";
import { roundDiv } from "./money";
import { areaValuePaise, discountBps, gstOn, marginBps } from "./sales";

/**
 * Pass 11, Group 2b: trade-wise quotations. The saved trade rate list holds our cost and our
 * selling rate per trade, description and unit. A works quotation picks its lines from it (or
 * types them), and the rate copied onto the quote may be edited there without changing the list.
 */

/** The trades a line belongs to. A new trade is one line here and a widened check (0121, 0122). */
export const TRADES = [
  "earthwork",
  "anti_termite",
  "pcc",
  "rcc",
  "steel",
  "shuttering",
  "brickwork",
  "plaster",
  "waterproofing",
  "flooring_tiling",
  "stone_work",
  "painting",
  "putty_pop",
  "false_ceiling",
  "doors_windows",
  "plumbing",
  "sanitary",
  "electrical",
  "fabrication",
  "kitchen",
  "demolition",
  "other",
] as const;
export type Trade = (typeof TRADES)[number];
export const TRADE_LABEL: Record<Trade, string> = {
  earthwork: "Earthwork",
  anti_termite: "Anti-termite",
  pcc: "PCC",
  rcc: "RCC",
  steel: "Steel reinforcement",
  shuttering: "Shuttering",
  brickwork: "Brickwork",
  plaster: "Plaster",
  waterproofing: "Waterproofing",
  flooring_tiling: "Flooring and tiling",
  stone_work: "Stone work",
  painting: "Painting",
  putty_pop: "Putty and POP",
  false_ceiling: "False ceiling",
  doors_windows: "Doors and windows",
  plumbing: "Plumbing",
  sanitary: "Sanitary fittings",
  electrical: "Electrical",
  fabrication: "Fabrication and grills",
  kitchen: "Kitchen platform",
  demolition: "Demolition",
  other: "Other work",
};

/** The units a line is priced in. */
export const TRADE_UNITS = ["sqft", "sqm", "cum", "cft", "rft", "rmt", "nos", "kg", "mt", "point", "lump_sum"] as const;
export type TradeUnit = (typeof TRADE_UNITS)[number];
export const TRADE_UNIT_LABEL: Record<TradeUnit, string> = {
  sqft: "sq ft",
  sqm: "sq m",
  cum: "cu m",
  cft: "cu ft",
  rft: "rft",
  rmt: "r m",
  nos: "nos",
  kg: "kg",
  mt: "MT",
  point: "point",
  lump_sum: "lump sum",
};

export const TRADE_GST_NOTE = "GST rates and SAC codes: CA to confirm.";

const rate = z.number().int().max(10_000_000_000);
const tradeRateFields = {
  trade: z.enum(TRADES),
  description: z.string().trim().min(2, "Describe the work in a few words").max(200),
  unit: z.enum(TRADE_UNITS),
  /** Our cost per unit. Null: not entered yet. */
  costRatePaise: rate.min(0).nullish(),
  /** Our selling rate per unit, copied onto a quotation. Null: not entered yet. */
  sellRatePaise: rate.min(1, "The selling rate must be above zero").nullish(),
  sac: z.string().trim().regex(/^[0-9]{4,8}$/, "SAC: 4 to 8 digits").nullish(),
  gstBps: z.number().int().min(0).max(2800).nullish(),
  active: z.boolean().optional(),
};

export const tradeRateCreateSchema = z.object(tradeRateFields).strict();
export type TradeRateCreate = z.infer<typeof tradeRateCreateSchema>;

export const tradeRatePatchSchema = z
  .object({ ...tradeRateFields, expectedUpdatedAt: z.string().datetime() })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).some((k) => k !== "expectedUpdatedAt"), "Nothing to update");
export type TradeRatePatch = z.infer<typeof tradeRatePatchSchema>;

/** A line of the list as the API returns it. Our cost and margin go to the office roles only. */
export interface TradeRate {
  id: string;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  costRatePaise: number | null;
  sellRatePaise: number | null;
  marginBps: number | null;
  sac: string | null;
  gstBps: number | null;
  active: boolean;
  updatedAt: string;
  /** Pass 13, 2.2: the worked cost is more than 5% above the typed cost (the list read only). */
  costMayBeOld?: boolean;
}

/** The margin of a line of the list, for the screen: null while either rate is missing. */
export function tradeMarginBps(sellRatePaise: number | null, costRatePaise: number | null): number | null {
  return sellRatePaise == null ? null : marginBps(sellRatePaise, costRatePaise);
}

/** Trades in list order, for sorting and grouping. */
export const tradeOrder = (t: Trade) => TRADES.indexOf(t);

// --- 2b.2: the starter list, and the list in and out by CSV -----------------------------------

/** A line of the starter list: no rates. The owner enters our cost and the selling rate. */
export interface StarterTradeRate {
  trade: Trade;
  description: string;
  unit: TradeUnit;
}

/** SAC of construction services, carried on every starter line. CA to confirm. */
export const STARTER_TRADE_SAC = "9954";

/** Common lines of residential work by trade, with no prices. */
export const STARTER_TRADE_RATES: readonly StarterTradeRate[] = [
  { trade: "earthwork", description: "Excavation in ordinary soil", unit: "cum" },
  { trade: "earthwork", description: "Backfilling with excavated earth, rammed", unit: "cum" },
  { trade: "earthwork", description: "Murrum filling in plinth, compacted", unit: "cum" },
  { trade: "anti_termite", description: "Anti-termite treatment before construction", unit: "sqft" },
  { trade: "pcc", description: "PCC 1:4:8 below footings", unit: "cum" },
  { trade: "pcc", description: "PCC 1:2:4 for floors", unit: "cum" },
  { trade: "rcc", description: "RCC M20 in footings, columns and beams", unit: "cum" },
  { trade: "rcc", description: "RCC M20 roof slab", unit: "cum" },
  { trade: "steel", description: "Reinforcement steel, cutting, bending and tying", unit: "kg" },
  { trade: "shuttering", description: "Shuttering for slab and beams", unit: "sqft" },
  { trade: "brickwork", description: "Brickwork 9 inch in CM 1:6", unit: "cum" },
  { trade: "brickwork", description: "Brickwork 4.5 inch partition in CM 1:4", unit: "sqft" },
  { trade: "brickwork", description: "AAC block masonry 6 inch", unit: "cum" },
  { trade: "plaster", description: "Internal plaster 12 mm in CM 1:6", unit: "sqft" },
  { trade: "plaster", description: "External plaster 20 mm in CM 1:4, two coats", unit: "sqft" },
  { trade: "plaster", description: "Ceiling plaster 6 mm in CM 1:3", unit: "sqft" },
  { trade: "waterproofing", description: "Terrace waterproofing, polymer coating", unit: "sqft" },
  { trade: "waterproofing", description: "Bathroom waterproofing", unit: "sqft" },
  { trade: "flooring_tiling", description: "Vitrified tile flooring 600 x 600, laying only", unit: "sqft" },
  { trade: "flooring_tiling", description: "Vitrified tile flooring 600 x 600, with tiles", unit: "sqft" },
  { trade: "flooring_tiling", description: "Wall dado tiles in bathrooms", unit: "sqft" },
  { trade: "flooring_tiling", description: "Tile skirting", unit: "rft" },
  { trade: "stone_work", description: "Granite on stairs, with nosing", unit: "rft" },
  { trade: "stone_work", description: "Kota stone flooring", unit: "sqft" },
  { trade: "painting", description: "Plastic emulsion, 2 coats on putty", unit: "sqft" },
  { trade: "painting", description: "Exterior emulsion, 2 coats with primer", unit: "sqft" },
  { trade: "painting", description: "Enamel paint on grills and doors", unit: "sqft" },
  { trade: "putty_pop", description: "Wall putty, 2 coats", unit: "sqft" },
  { trade: "putty_pop", description: "POP punning on walls", unit: "sqft" },
  { trade: "false_ceiling", description: "Gypsum false ceiling", unit: "sqft" },
  { trade: "false_ceiling", description: "POP cornice", unit: "rft" },
  { trade: "doors_windows", description: "Flush door with frame, fixed", unit: "nos" },
  { trade: "doors_windows", description: "UPVC sliding window", unit: "sqft" },
  { trade: "doors_windows", description: "Aluminium sliding window", unit: "sqft" },
  { trade: "plumbing", description: "Bathroom plumbing, CPVC and drainage", unit: "nos" },
  { trade: "plumbing", description: "Kitchen plumbing point", unit: "point" },
  { trade: "plumbing", description: "Overhead tank fitting and connections", unit: "lump_sum" },
  { trade: "sanitary", description: "Sanitary fittings fixed, per bathroom", unit: "nos" },
  { trade: "electrical", description: "Electrical point wiring with switch", unit: "point" },
  { trade: "electrical", description: "Distribution board with MCBs, fixed", unit: "nos" },
  { trade: "fabrication", description: "MS grill fabrication and fixing", unit: "kg" },
  { trade: "fabrication", description: "MS gate fabrication and fixing", unit: "kg" },
  { trade: "fabrication", description: "SS railing", unit: "rft" },
  { trade: "kitchen", description: "Granite kitchen platform with sink cut-out", unit: "rft" },
  { trade: "demolition", description: "Demolition of brick masonry, debris removed", unit: "cum" },
  { trade: "demolition", description: "Removing old floor tiles", unit: "sqft" },
];

/** The key a line of the list is known by: its trade, description (trimmed, any case) and unit. */
export const tradeLineKey = (l: { trade: string; description: string; unit: string }) => `${l.trade}|${l.description.trim().toLowerCase()}|${l.unit}`;

export const TRADE_RATE_IMPORT_HEADER = ["trade", "description", "unit", "cost_rate", "sell_rate", "sac", "gst_pct"] as const;
/** The export adds whether each line is in use; the import ignores it. */
export const TRADE_RATE_EXPORT_HEADER = [...TRADE_RATE_IMPORT_HEADER, "active"] as const;
export const TRADE_RATE_IMPORT_MAX_ROWS = 500;

const byLabel = <K extends string>(keys: readonly K[], labels: Record<K, string>, text: string): K | null => {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ");
  return keys.find((k) => k === t || labels[k].toLowerCase() === t) ?? null;
};
/** A trade typed by its key ("flooring_tiling") or its label ("Flooring and tiling"). */
export const readTrade = (text: string): Trade | null => byLabel(TRADES, TRADE_LABEL, text);
/** A unit typed by its key ("sqft") or its label ("sq ft"). */
export const readTradeUnit = (text: string): TradeUnit | null => byLabel(TRADE_UNITS, TRADE_UNIT_LABEL, text);

/** Rupees with up to two decimals as paise; blank is null; anything else undefined (a mistake). */
export function readRupees(text: string): number | null | undefined {
  const t = text.trim().replace(/,/g, "").replace(/^₹/, "");
  if (t === "") return null;
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return undefined;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

export interface TradeRateListRow {
  row: number;
  label: string;
  line?: TradeRateCreate;
  error?: string;
}

/**
 * Reads a trade rate list (CSV whose first line starts with TRADE_RATE_IMPORT_HEADER). Each row
 * is a line ready to add, or a plain mistake on its row. The same line twice in one file is a
 * mistake on the second. Whether a line is already in the books is the server's check.
 */
export function readTradeRateList(csv: string): { error?: string; rows: TradeRateListRow[] } {
  const read = readCsvList(csv, TRADE_RATE_IMPORT_HEADER, TRADE_RATE_IMPORT_MAX_ROWS);
  if (read.error) return { error: read.error, rows: [] };
  const seen = new Map<string, number>();
  return {
    rows: read.rows.map(({ row, cells, error }) => {
      const label = cells.description || `Row ${row}`;
      if (error) return { row, label, error };
      const trade = readTrade(cells.trade);
      if (!trade) return { row, label, error: ERROR_MESSAGES.TRADE_IMPORT_TRADE(cells.trade) };
      const unit = readTradeUnit(cells.unit);
      if (!unit) return { row, label, error: ERROR_MESSAGES.TRADE_IMPORT_UNIT(cells.unit) };
      const cost = readRupees(cells.cost_rate);
      const sell = readRupees(cells.sell_rate);
      if (cost === undefined || sell === undefined) return { row, label, error: ERROR_MESSAGES.TRADE_IMPORT_RATE };
      const gstText = cells.gst_pct.replace(/%$/, "").trim();
      if (gstText !== "" && !/^\d{1,2}(\.\d{1,2})?$/.test(gstText)) return { row, label, error: ERROR_MESSAGES.TRADE_IMPORT_GST };
      const parsed = tradeRateCreateSchema.safeParse({
        trade, description: cells.description, unit, costRatePaise: cost, sellRatePaise: sell,
        sac: cells.sac || null, gstBps: gstText === "" ? null : Math.round(Number(gstText) * 100),
      });
      if (!parsed.success) return { row, label, error: parsed.error.issues[0]!.message };
      const key = tradeLineKey(parsed.data);
      const earlier = seen.get(key);
      if (earlier !== undefined) return { row, label, error: ERROR_MESSAGES.TRADE_IMPORT_SAME_IN_LIST(earlier) };
      seen.set(key, row);
      return { row, label, line: parsed.data };
    }),
  };
}

// --- 2b.3: the works quotation ----------------------------------------------------------------

/** Turnkey: three tiers priced on the built-up area (as before). Works: priced lines of trades. */
export const QUOTATION_KINDS = ["turnkey", "works"] as const;
export type QuotationKind = (typeof QUOTATION_KINDS)[number];
export const QUOTATION_KIND_LABEL: Record<QuotationKind, string> = { turnkey: "Whole house, three tiers", works: "Trade works" };

/** At most this many lines on one works quotation. */
export const WORKS_MAX_LINES = 100;

/** A works quotation's payment schedule to start from; edited on the quotation. */
export const DEFAULT_WORKS_STAGES: ReadonlyArray<{ name: string; bps: number }> = [
  { name: "Start of work", bps: 5000 },
  { name: "On completion", bps: 5000 },
];

/** Terms printed on a works quotation unless it has its own (Pass 11, 2b.7). */
export const DEFAULT_WORKS_TERMS = [
  "Rates exclude GST, which is charged extra at the prevailing rate.",
  "Quantities are estimates. Work is measured on site and billed at the rates in this quotation.",
  "Work not listed here, and changes made after work starts, are charged as extra work at agreed rates.",
  "Payments are due within 7 days of each stage demand. Work on the next stage starts once the previous demand is paid.",
  "Water and electricity at site are provided by the client unless stated otherwise.",
  "This quotation is valid until the date shown. The client signs this quotation, or a civil labour contract, on booking.",
].join("\n");

export interface WorksAmounts {
  /** Each line's amount: quantity × rate, to the paisa (an optional line's too). */
  linePaise: number[];
  /** Pass 13, 2.1: the optional lines' amounts before GST, left out of every figure below. */
  optionalPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  gstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
}

/**
 * A works quotation's money: each line round(qty × rate), the taxable total their sum, CGST and
 * SGST at half the rate each (construction is taxed where the site is), the total rounded to the
 * rupee as a tier's is.
 */
export function worksAmounts(lines: ReadonlyArray<{ qty: string; ratePaise: number; optional?: boolean | null }>, gstBps: number): WorksAmounts {
  const linePaise = lines.map((l) => areaValuePaise(l.qty, l.ratePaise));
  // Pass 13, 2.1: an optional line is never in the taxable value, GST or total.
  const taxablePaise = linePaise.reduce((s, x, i) => (lines[i]!.optional ? s : s + x), 0);
  const optionalPaise = linePaise.reduce((s, x, i) => (lines[i]!.optional ? s + x : s), 0);
  const g = gstOn(taxablePaise, gstBps);
  const raw = taxablePaise + g.gstPaise;
  const totalPaise = roundDiv(BigInt(raw), 100n) * 100;
  return { linePaise, optionalPaise, taxablePaise, cgstPaise: g.cgstPaise, sgstPaise: g.sgstPaise, gstPaise: g.gstPaise, roundOffPaise: totalPaise - raw, totalPaise };
}

/** The trades of a quotation's lines, in list order, each once. */
export const tradesOf = (lines: ReadonlyArray<{ trade: Trade }>): Trade[] => TRADES.filter((t) => lines.some((l) => l.trade === t));

// --- 2b.4: our cost and the margin on a works quotation (never printed) -----------------------

export interface WorksMargin {
  /** The quoted value of the lines whose cost is known. */
  salePaise: number;
  costPaise: number;
  marginPaise: number;
  /** Margin on the sale, as a tier's; null when no line has a cost. */
  marginBps: number | null;
  /** Lines with no cost (typed, or the list had none): left out of the sums above. */
  linesWithoutCost: number;
}

/** The margin over the lines whose cost is known. Display only: it never blocks (ruling 3). */
export function worksMargin(all: ReadonlyArray<{ qty: string; amountPaise: number; costRatePaise?: number | null; optional?: boolean | null }>): WorksMargin {
  // Pass 13, 2.1: an option not taken is no sale, so it is left out of the margin.
  const lines = all.filter((l) => !l.optional);
  let salePaise = 0;
  let costPaise = 0;
  let linesWithoutCost = 0;
  for (const l of lines) {
    if (l.costRatePaise == null) {
      linesWithoutCost++;
      continue;
    }
    salePaise += l.amountPaise;
    costPaise += areaValuePaise(l.qty, l.costRatePaise);
  }
  const known = lines.length - linesWithoutCost;
  return { salePaise, costPaise, marginPaise: salePaise - costPaise, marginBps: known && salePaise > 0 ? marginBps(salePaise, costPaise) : null, linesWithoutCost };
}

// --- 2b.7: a works quotation printed as a bill of quantities -----------------------------------

/** A works quotation's lines by trade, in list order, each with its subtotal. Printing only. */
export function worksByTrade<L extends { trade: Trade; amountPaise: number }>(lines: readonly L[]): Array<{ trade: Trade; lines: L[]; subtotalPaise: number }> {
  return tradesOf(lines).map((trade) => {
    const of = lines.filter((l) => l.trade === trade);
    return { trade, lines: of, subtotalPaise: of.reduce((s, l) => s + l.amountPaise, 0) };
  });
}

/**
 * Review M-3: the deepest cut of any line of the list below its list rate, in basis points, and the
 * line it is on (1-based). The approval limit is checked against it, as against a turnkey quotation's
 * deepest tier, so one deep cut is not hidden by another line priced above the list.
 */
export function worksDeepestCut(lines: ReadonlyArray<{ listRatePaise: number | null; ratePaise: number }>): { bps: number; lineNo: number | null } {
  let best = { bps: 0, lineNo: null as number | null };
  lines.forEach((l, i) => {
    if (l.listRatePaise == null) return;
    const bps = discountBps(l.listRatePaise, l.ratePaise);
    if (bps > best.bps) best = { bps, lineNo: i + 1 };
  });
  return best;
}

const pctText = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

/**
 * Review M-17: one sentence per line whose list GST rate differs from the rate this quotation
 * charges on its total ("Line 3: the list says 12%, this quotation charges 18%."). Per-line GST
 * waits for the CA.
 */
export function worksGstMismatches(lines: ReadonlyArray<{ gstBps: number | null }>, gstBps: number): string[] {
  return lines.flatMap((l, i) => (l.gstBps != null && l.gstBps !== gstBps ? [`Line ${i + 1}: the list says ${pctText(l.gstBps)}, this quotation charges ${pctText(gstBps)}.`] : []));
}

// --- Pass 13, 2.2: rate analysis, our cost worked out from norms, last price and labour ----------

/** One material row of a rate analysis: the norm's quantity per unit at the item's last price (null: never bought). */
export interface AnalysisRowInput {
  qtyPerUnit: string;
  ratePaise: number | null;
}

export interface WorkedCost {
  /** Each row's amount per unit of work; null for an item never bought ("No price yet"). */
  rowPaise: Array<number | null>;
  materialPaise: number;
  labourPaise: number;
  sundriesPaise: number;
  /** Null ("Incomplete") while any row has no price: never a lower figure. */
  workedPaise: number | null;
}

/**
 * The worked cost of one unit of work: each material row round(qty per unit × last price), labour
 * per unit, and sundries at `sundriesBps` of materials and labour. A row with no price makes it
 * incomplete (null), never a lower figure.
 */
export function workedCost(rows: readonly AnalysisRowInput[], labourPerUnitPaise: number | null, sundriesBps: number | null): WorkedCost {
  const rowPaise = rows.map((r) => (r.ratePaise == null ? null : areaValuePaise(r.qtyPerUnit, r.ratePaise)));
  const materialPaise = rowPaise.reduce<number>((s, x) => s + (x ?? 0), 0);
  const labourPaise = labourPerUnitPaise ?? 0;
  const sundriesPaise = Number(roundDiv(BigInt(materialPaise + labourPaise) * BigInt(sundriesBps ?? 0), 10000n));
  const complete = rowPaise.every((x) => x != null);
  return { rowPaise, materialPaise, labourPaise, sundriesPaise, workedPaise: complete ? materialPaise + labourPaise + sundriesPaise : null };
}

/** The trade list marks a line whose worked cost is more than 5% above the cost typed on it. */
export const COST_OUT_OF_DATE_BPS = 500;
export function costMayBeOld(costRatePaise: number | null, workedPaise: number | null): boolean {
  if (costRatePaise == null || workedPaise == null) return false;
  return (workedPaise - costRatePaise) * 10_000 > costRatePaise * COST_OUT_OF_DATE_BPS;
}

/** The owner's labour per unit and sundries on a line of the list. */
export const rateAnalysisInputSchema = z
  .object({
    labourPerUnitPaise: z.number().int().min(0).max(100_000_000).nullable(),
    sundriesBps: z.number().int().min(0, "0% to 100%").max(10_000, "0% to 100%").nullable(),
  })
  .strict();
export type RateAnalysisInput = z.infer<typeof rateAnalysisInputSchema>;
