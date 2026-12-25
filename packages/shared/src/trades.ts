import { z } from "zod";
import { marginBps } from "./sales";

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
}

/** The margin of a line of the list, for the screen: null while either rate is missing. */
export function tradeMarginBps(sellRatePaise: number | null, costRatePaise: number | null): number | null {
  return sellRatePaise == null ? null : marginBps(sellRatePaise, costRatePaise);
}

/** Trades in list order, for sorting and grouping. */
export const tradeOrder = (t: Trade) => TRADES.indexOf(t);
