import { z } from "zod";
import { DATE_FORMATS } from "../bankcsv";
import { dateSchema, monthSchema } from "./accounting";

const uuid = z.string().uuid();
const paise = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** A GST return period, YYYY-MM. */
export const periodSchema = monthSchema;

// --- GSTR-2B reconciliation --------------------------------------------------------------------

/** How a GSTR-2B invoice or a purchase bill came out of the reconciliation. */
export const GST_RECON_STATUSES = ["matched", "amount_mismatch", "date_mismatch", "gstin_mismatch", "missing_in_books", "missing_in_2b"] as const;
export type GstReconStatus = (typeof GST_RECON_STATUSES)[number];

export const GST_RECON_LABEL: Record<GstReconStatus, string> = {
  matched: "Matched",
  amount_mismatch: "Value/tax mismatch",
  date_mismatch: "Date mismatch",
  gstin_mismatch: "GSTIN mismatch",
  missing_in_books: "In 2B, not in books",
  missing_in_2b: "In books, not in 2B",
};

/** The accountant's follow-up on a row: open (default), accepted (difference accepted), flagged (chase the supplier, GST held). */
export const GST_RECON_RESOLUTIONS = ["open", "accepted", "flagged"] as const;
export type GstReconResolution = (typeof GST_RECON_RESOLUTIONS)[number];

export const gstr2bImportSchema = z
  .object({
    /** The JSON file's text as downloaded from the portal (at most ~20 MB). */
    content: z.string().min(2).max(20_000_000),
    fileName: z.string().trim().max(200).optional(),
    /** Overrides the period in the file (rtnprd); required when the file has none. */
    period: periodSchema.optional(),
  })
  .strict();

export const gstReconActionSchema = z
  .object({
    resolution: z.enum(GST_RECON_RESOLUTIONS),
    note: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((a) => a.resolution === "open" || (a.note ?? "").length > 0, { message: "Add a note", path: ["note"] });

/** Amount tolerance (paise) within which 2B and books values count as equal: ₹1 per invoice (rounding). */
export const GST_RECON_TOLERANCE_PAISE = 100;

// --- GST on advances ----------------------------------------------------------------------------

export const gstAdvanceCreateSchema = z
  .object({
    /** A posted receipt voucher from the client. */
    voucherId: uuid,
    /** The client the advance is from (a party on the voucher). */
    partyId: uuid,
    /** Received amount treated as an advance for a future supply (GST inclusive). Default: the receipt's amount from this client. */
    amountPaise: paise.refine((v) => v > 0, "Amount must be above zero").optional(),
    gstBps: z.number().int().min(0).max(10000),
    /** State code where the supply will be made (default: the project's state, else the company's). */
    placeOfSupply: z.string().regex(/^\d{2}$/).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

export const gstAdvanceAdjustSchema = z
  .object({
    /** A posted sales invoice to the same client. */
    salesInvoiceId: uuid,
    /** Taxable value of the advance set off against this invoice. */
    taxablePaise: paise.refine((v) => v > 0, "Amount must be above zero"),
    date: dateSchema,
  })
  .strict();

/**
 * Splits a GST-inclusive amount into taxable value and tax: taxable = round(amount x 10000 /
 * (10000 + rate)); intra-state tax is halved into CGST and SGST (SGST takes any odd paisa).
 */
export function splitInclusive(amountPaise: number, gstBps: number, interState: boolean) {
  const taxable = Math.round((amountPaise * 10000) / (10000 + gstBps));
  const tax = amountPaise - taxable;
  if (interState) return { taxablePaise: taxable, igstPaise: tax, cgstPaise: 0, sgstPaise: 0 };
  const cgst = Math.floor(tax / 2);
  return { taxablePaise: taxable, igstPaise: 0, cgstPaise: cgst, sgstPaise: tax - cgst };
}

/** Tax on a taxable value at a rate (half each to CGST/SGST intra-state, rounded per head). */
export function taxOn(taxablePaise: number, gstBps: number, interState: boolean) {
  if (interState) return { igstPaise: Math.round((taxablePaise * gstBps) / 10000), cgstPaise: 0, sgstPaise: 0 };
  const half = Math.round((taxablePaise * gstBps) / 20000);
  return { igstPaise: 0, cgstPaise: half, sgstPaise: half };
}

// --- bank reconciliation ------------------------------------------------------------------------

export const columnMappingSchema = z
  .object({
    date: z.string().trim().min(1).max(100),
    description: z.string().trim().min(1).max(100),
    ref: z.string().trim().max(100).nullish(),
    withdrawal: z.string().trim().max(100).nullish(),
    deposit: z.string().trim().max(100).nullish(),
    amount: z.string().trim().max(100).nullish(),
    drCr: z.string().trim().max(100).nullish(),
    balance: z.string().trim().max(100).nullish(),
    dateFormat: z.enum(DATE_FORMATS),
  })
  .strict();

export const bankPreviewSchema = z
  .object({
    content: z.string().min(1).max(5_000_000),
    /** Without a mapping the server picks a preset from the headers. */
    mapping: columnMappingSchema.optional(),
  })
  .strict();

export const bankImportSchema = z
  .object({
    accountId: uuid,
    content: z.string().min(1).max(5_000_000),
    mapping: columnMappingSchema,
    fileName: z.string().trim().max(200).optional(),
  })
  .strict();

export const bankAutoMatchSchema = z
  .object({
    accountId: uuid,
    /** Book and bank dates may differ by up to this many days (cheques take time to clear). */
    dateWindowDays: z.number().int().min(0).max(60).default(7),
  })
  .strict();

export const bankManualMatchSchema = z.object({ journalLineId: uuid }).strict();

export const bankVoucherFromLineSchema = z
  .object({
    /** The other side of the entry: expense, party control, income, ... (not a cash/bank account). */
    accountId: uuid,
    partyId: uuid.nullish(),
    projectId: uuid.nullish(),
    narration: z.string().trim().min(1).max(500),
  })
  .strict();

export const BANK_LINE_STATUSES = ["unmatched", "matched", "voucher_pending", "ignored"] as const;
export type BankLineStatus = (typeof BANK_LINE_STATUSES)[number];

export const bankIgnoreSchema = z.object({ reason: z.string().trim().min(1).max(300) }).strict();

// --- Partners' year-end (Pass 8, 1.4) -----------------------------------------------------------

/** Interest on partners' capital is deductible up to 12% a year (section 40(b); CA to confirm under the 2025 Act). */
export const PARTNERS_MAX_INTEREST_BPS = 1200;

/** A financial year as "26-27" or "2026-27", read as "26-27". */
export const partnersFySchema = z
  .string()
  .trim()
  .regex(/^(\d{2}|\d{4})-\d{2}$/, "Give the financial year as 2026-27")
  .transform((fy) => (fy.length === 7 ? fy.slice(2) : fy))
  .refine((fy) => (Number(fy.slice(0, 2)) + 1) % 100 === Number(fy.slice(3)), "Give the financial year as 2026-27");

/** The working asked for: the year, and the remuneration each partner's deed allows. */
export const partnersYearEndSchema = z
  .object({
    fy: partnersFySchema,
    remuneration: z
      .array(z.object({ partyId: uuid, deedPaise: paise }).strict())
      .max(50)
      .refine((rows) => new Set(rows.map((r) => r.partyId)).size === rows.length, "Give each partner once"),
  })
  .strict();
export type PartnersYearEndInput = z.infer<typeof partnersYearEndSchema>;

export const partnersInterestSchema = z.object({ interestBps: z.number().int().min(0).nullable() }).strict();

/** Shown beside every figure of the partners' year-end. */
export const PARTNERS_CA_NOTE = "40(b) limits, 12% interest and TDS under 194T on partner payments: CA to confirm under the Income-tax Act 2025.";
export const PARTNERS_NO_INTEREST_NOTE = "The deed allows no interest";

/** Pass 8 ruling: shown wherever a TDS section ("194C" and so on) is shown, until the CA maps it. */
export const TDS_2025_NOTE = "CA to confirm: Income-tax Act 2025 section 393 mapping";
