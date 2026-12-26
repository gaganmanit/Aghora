import { fyOf } from "../fy";
import { z } from "zod";
import { computeDocTotals, computeLine, type DocTotals, type LineTax } from "../gst";
import { dateSchema } from "./accounting";

/** Document-number prefixes: purchase bill, sales (tax) invoice. */
export const PURCHASE_BILL_PREFIX = "PB";
export const SALES_INVOICE_PREFIX = "SI";
/** Pass 13, 2.7: a bill of supply (sale of land, no GST) has its own gapless series. */
export const BILL_OF_SUPPLY_PREFIX = "BOS";
export const SALES_DOCUMENT_KINDS = ["tax_invoice", "bill_of_supply"] as const;
export type SalesDocumentKind = (typeof SALES_DOCUMENT_KINDS)[number];
/** What the print says on a bill of supply. CA to confirm. */
export const BILL_OF_SUPPLY_NOTE = "Bill of supply. Sale of land: GST not applicable (CA to confirm)";

/** SAC for construction services, the default on sales invoice lines. */
export const DEFAULT_SAC = "9954";

/** TDS sections a purchase bill can deduct under; rates (bps) come from setting `tds.sections`. */
export const TDS_SECTIONS = ["194C-IND", "194C-OTH", "194J-PROF", "194J-TECH", "194I-PM", "194I-LB"] as const;
export type TdsSection = (typeof TDS_SECTIONS)[number];

/** Work orders and RA bills deduct under 194C only (contractors). */
export const CONTRACT_TDS_SECTIONS = ["194C-IND", "194C-OTH"] as const satisfies readonly TdsSection[];
export type ContractTdsSection = (typeof CONTRACT_TDS_SECTIONS)[number];

/** What each section is for, as the bill form lists it. The 194J and 194I rates are for the CA to confirm. */
export const TDS_SECTION_LABEL: Record<TdsSection, string> = {
  "194C-IND": "194C contractor (individual or HUF)",
  "194C-OTH": "194C contractor (firm or company)",
  "194J-PROF": "194J professional fees 10%",
  "194J-TECH": "194J technical services 2%",
  "194I-PM": "194I machinery or equipment hire 2%",
  "194I-LB": "194I land or building rent 10%",
};

/** Sections whose rates the CA has not confirmed yet (the bill form shows "CA to confirm rate"). */
export const TDS_SECTIONS_CA_TO_CONFIRM: readonly TdsSection[] = ["194J-PROF", "194J-TECH", "194I-PM", "194I-LB"];

const bps = z.number().int().min(0).max(10000);

/** Value of setting `tds.sections`: basis points per section, e.g. {"194C-IND":100,"194C-OTH":200,"194J-PROF":1000}. */
export const tdsSectionsSchema = z
  .object({
    "194C-IND": bps,
    "194C-OTH": bps,
    "194J-PROF": bps.optional(),
    "194J-TECH": bps.optional(),
    "194I-PM": bps.optional(),
    "194I-LB": bps.optional(),
  })
  .strict();

/** Largest taxable value of one line (₹1,000 crore), so document totals stay exact integers. */
export const MAX_LINE_PAISE = 10_000_000_000_000;

/** Bill number as compared for duplicates: uppercase, letters and digits only ("inv-12" = "INV 12"). */
export function normalizeBillNo(billNo: string): string {
  return billNo.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const stateCode = z.string().regex(/^[0-9]{2}$/, "State code must be 2 digits");
const hsnSac = z.string().trim().regex(/^[0-9]{4,8}$/, "HSN/SAC must be 4 to 8 digits");
const paise = z.number().int().min(0).max(MAX_LINE_PAISE);

/** Quantity as a decimal string with up to 3 decimals ("10", "2.5"); a plain number is accepted too. */
const qtySchema = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : v),
  z
    .string()
    .trim()
    .regex(/^\d{1,11}(\.\d{1,3})?$/, "Quantity must be a number with up to 3 decimals")
    .refine((q) => Number(q) > 0, "Quantity must be above zero"),
);

/** qty × rate in paise, exactly (thousandths of a unit times paise, rounded half up). */
function lineTaxable(qty: string, ratePaise: number): bigint {
  const [whole, frac = ""] = qty.split(".");
  const qty1000 = BigInt(whole!) * 1000n + BigInt(frac.padEnd(3, "0"));
  return (2n * qty1000 * BigInt(ratePaise) + 1000n) / 2000n;
}

export const purchaseBillLineSchema = z
  .object({
    description: text(300),
    hsnSac: hsnSac.nullish(),
    /** An expense ledger (5xxx) or a fixed-asset ledger (under 1200). */
    accountId: uuid,
    /** Defaults to the bill's project. */
    projectId: uuid.nullish(),
    qty: qtySchema,
    unit: text(20),
    ratePaise: z.number().int().min(1).max(MAX_LINE_PAISE),
    gstBps: bps,
    /** Input tax credit can be claimed; otherwise the tax is part of the line's cost. */
    itcEligible: z.boolean().default(true),
    /** The purchase-order line this line bills (bills against a PO); its ledger is then 2170. */
    poLineId: uuid.nullish(),
  })
  .strict()
  .superRefine((l, ctx) => {
    if (lineTaxable(l.qty, l.ratePaise) > BigInt(MAX_LINE_PAISE)) {
      ctx.addIssue({ code: "custom", path: ["ratePaise"], message: "Line amount is too large" });
    }
  });
export type PurchaseBillLine = z.infer<typeof purchaseBillLineSchema>;

const purchaseBillFields = {
  /** A vendor or contractor. */
  partyId: uuid,
  billNo: text(50).refine((b) => normalizeBillNo(b).length > 0, "Bill number needs a letter or digit"),
  billDate: dateSchema,
  /**
   * Pass 10, 1.1: the day the books take the bill; defaults to the bill date. On or after the bill
   * date (POSTING_BEFORE_BILL), not after today, and in an open month (PERIOD_LOCKED names the
   * first open day).
   */
  postingDate: dateSchema.nullish(),
  projectId: uuid.nullish(),
  placeOfSupply: stateCode,
  tdsSection: z.enum(TDS_SECTIONS).nullish(),
  /** Reverse charge is not supported in Release 1 (the API refuses true with RCM_NOT_SUPPORTED). */
  reverseCharge: z.boolean().optional(),
  notes: text(500).nullish(),
  /** The purchase order this bill is for (3-way match). */
  purchaseOrderId: uuid.nullish(),
  /**
   * Why lines go to a project-cost ledger without the purchase order although the vendor has
   * goods received and not billed on the project (the API refuses such a bill without it:
   * OPEN_GRNS_UNBILLED), e.g. "Freight charged separately".
   */
  openGrnNote: text(500).nullish(),
  lines: z.array(purchaseBillLineSchema).min(1, "A bill needs at least one line").max(200),
};

export const purchaseBillCreateSchema = z.object(purchaseBillFields).strict();
export type PurchaseBillCreate = z.infer<typeof purchaseBillCreateSchema>;

/** Fields to change on a draft bill; `lines` replaces all lines. The server re-validates the merged bill. */
export const purchaseBillPatchSchema = z
  .object(purchaseBillFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type PurchaseBillPatch = z.infer<typeof purchaseBillPatchSchema>;

export const salesInvoiceLineSchema = z
  .object({
    description: text(300),
    sac: hsnSac.default(DEFAULT_SAC),
    taxablePaise: paise.refine((p) => p > 0, "Taxable value must be above zero"),
    gstBps: bps,
  })
  .strict();
export type SalesInvoiceLine = z.infer<typeof salesInvoiceLineSchema>;

const salesInvoiceFields = {
  /** A client. */
  partyId: uuid,
  projectId: uuid,
  invoiceDate: dateSchema,
  placeOfSupply: stateCode,
  /** The billing milestone this invoice raises (e.g. "Plinth"); a failed quality inspection of it holds approval. */
  milestone: text(100).nullish(),
  notes: text(500).nullish(),
  lines: z.array(salesInvoiceLineSchema).min(1, "An invoice needs at least one line").max(200),
};

export const salesInvoiceCreateSchema = z.object(salesInvoiceFields).strict();
export type SalesInvoiceCreate = z.infer<typeof salesInvoiceCreateSchema>;

export const salesInvoicePatchSchema = z
  .object(salesInvoiceFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type SalesInvoicePatch = z.infer<typeof salesInvoicePatchSchema>;

export interface DocAmounts {
  lines: LineTax[];
  totals: DocTotals;
}

/**
 * Line taxes and totals of a purchase bill (rounded to the rupee; TDS on the taxable
 * value). The API posts these numbers and the web shows the same.
 */
export function purchaseBillAmounts(
  lines: ReadonlyArray<{ qty: string; ratePaise: number; gstBps: number }>,
  opts: { interState: boolean; tdsBps: number },
): DocAmounts {
  const lineTax = lines.map((l) =>
    computeLine({ qty: l.qty, ratePaise: l.ratePaise, gstBps: l.gstBps, interState: opts.interState }),
  );
  return { lines: lineTax, totals: computeDocTotals(lineTax, { tdsBps: opts.tdsBps, roundToRupee: true }) };
}

/** Line taxes and totals of a sales invoice (rounded to the rupee; no TDS). */
export function salesInvoiceAmounts(
  lines: ReadonlyArray<{ taxablePaise: number; gstBps: number }>,
  opts: { interState: boolean },
): DocAmounts {
  const lineTax = lines.map((l) =>
    computeLine({ qty: "1", ratePaise: l.taxablePaise, gstBps: l.gstBps, interState: opts.interState }),
  );
  return { lines: lineTax, totals: computeDocTotals(lineTax, { roundToRupee: true }) };
}

/**
 * Pass 10 review M-6: a late bill whose posting date falls in a later financial year than its bill
 * date (its number series is the bill date's year; its journal, input tax and expense the posting
 * date's). Null when both dates are in one year.
 */
export function lateBillYearNote(billDate: string, postingDate: string | null | undefined): string | null {
  if (!postingDate || postingDate === billDate) return null;
  let billFy: string, postFy: string;
  try {
    billFy = fyOf(billDate);
    postFy = fyOf(postingDate);
  } catch {
    return null; // a date still being typed
  }
  return billFy === postFy ? null : `This bill is dated in ${billFy} and posts in ${postFy}. CA to confirm.`;
}
