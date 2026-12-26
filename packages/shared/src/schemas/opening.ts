import { z } from "zod";
import { dateSchema } from "./accounting";

/**
 * Pass 11, 1.1: the firm's one opening document. Every amount that exists on the day the books
 * start is a row of one of these sections. Group 1 lists every key now (cash and bank, old dues,
 * partners, other ledgers), and later groups register the rest (client stages, JV tranches, site
 * stock, assets). The database check on `opening_balance_rows.section` uses the same list.
 */
export const OPENING_SECTIONS = ["cash_bank", "party_dues", "partners", "ledgers", "client_stages", "jv_tranches", "site_stock", "assets"] as const;
export type OpeningSection = (typeof OPENING_SECTIONS)[number];

export const OPENING_SECTION_LABEL: Record<OpeningSection, string> = {
  cash_bank: "Cash and bank",
  party_dues: "Old dues",
  partners: "Partners",
  ledgers: "Other ledgers",
  client_stages: "Client money before the ERP",
  jv_tranches: "Land payments before the ERP",
  site_stock: "Opening stock",
  assets: "Tools and machines",
};

/** Rows a section may hold. */
export const OPENING_MAX_ROWS = 500;

/**
 * What an old-dues row is. Each kind posts on its own ledger and side: an old bill is owed to a
 * supplier or contractor (Cr 2110), an old invoice is owed by a client (Dr 1130), and so on.
 */
export const OPENING_DUE_KINDS = ["bill", "invoice", "advance_paid", "advance_received", "wages_due", "labour_advance", "retention_held"] as const;
export type OpeningDueKind = (typeof OPENING_DUE_KINDS)[number];

export const OPENING_DUE: Record<OpeningDueKind, { label: string; ledger: string; side: "debit" | "credit"; parties: string }> = {
  bill: { label: "Old bill we owe", ledger: "2110", side: "credit", parties: "supplier or contractor" },
  invoice: { label: "Old invoice a client owes", ledger: "1130", side: "debit", parties: "client" },
  advance_paid: { label: "Advance we paid", ledger: "1140", side: "debit", parties: "supplier or contractor" },
  advance_received: { label: "Advance a client paid", ledger: "2160", side: "credit", parties: "client" },
  wages_due: { label: "Wages owed", ledger: "2120", side: "credit", parties: "labourer" },
  labour_advance: { label: "Advance to a labourer", ledger: "1150", side: "debit", parties: "labourer" },
  /** Pass 11 review M-5: retention we hold from a contractor, per site, so it can be released later. */
  retention_held: { label: "Retention we hold", ledger: "2150", side: "credit", parties: "contractor" },
};

export const OPENING_PARTNER_LEDGERS = ["capital", "current"] as const;
export type OpeningPartnerLedger = (typeof OPENING_PARTNER_LEDGERS)[number];

/** Shown on the opening balances screen. */
export const OPENING_CA_NOTE = "How old dues and the taxes on them are carried: CA to confirm.";
export const OPENING_ITC_NOTE =
  "The GST working's own opening credit is the gst.itc_opening setting (Pass 10). Keep the two equal. CA to confirm.";
export const OPENING_PARTNERS_NOTE = "How partners' capital is carried in the opening: CA to confirm.";

export const openingCreateSchema = z
  .object({
    /** The day the books start; the opening journal is dated this day. */
    asOf: dateSchema,
    note: z.string().trim().max(500).nullish(),
    requestId: z.string().uuid(),
  })
  .strict();
export type OpeningCreate = z.infer<typeof openingCreateSchema>;

const paise = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const openingRowSchema = z
  .object({
    accountId: z.string().uuid().nullish(),
    partyId: z.string().uuid().nullish(),
    projectId: z.string().uuid().nullish(),
    debitPaise: paise.optional(),
    creditPaise: paise.optional(),
    /** An old bill or invoice still open on the start date: its number and date. */
    docNo: z.string().trim().min(1).max(40).nullish(),
    docDate: dateSchema.nullish(),
    /** The section's own fields (the kind of due, the partner's ledger, an item and quantity...). */
    ref: z.record(z.unknown()).optional(),
    note: z.string().trim().max(300).nullish(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if ((r.debitPaise ?? 0) > 0 && (r.creditPaise ?? 0) > 0) {
      ctx.addIssue({ code: "custom", path: ["creditPaise"], message: "Give a debit or a credit, not both" });
    }
    if (!r.docNo !== !r.docDate) {
      ctx.addIssue({ code: "custom", path: [r.docNo ? "docDate" : "docNo"], message: "Give the bill's number and its date together" });
    }
  });
export type OpeningRowInput = z.infer<typeof openingRowSchema>;

export const openingRowsSchema = z
  .object({
    rows: z.array(openingRowSchema).max(OPENING_MAX_ROWS, `Up to ${OPENING_MAX_ROWS} rows in a section`),
    /** The opening's saved version as the screen loaded it (its updatedAt). */
    expectedRevision: z.string().datetime({ offset: true }),
  })
  .strict();
export type OpeningRows = z.infer<typeof openingRowsSchema>;
