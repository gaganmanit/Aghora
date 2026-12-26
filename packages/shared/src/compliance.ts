import { z } from "zod";
import { dateSchema } from "./schemas/accounting";

/**
 * Pass 8, 4.6 (research D2), with Pass 9, 4.5 (research D1): return and deposit due dates. Shared by
 * the due-date list, its escalation source and the Month close dashboard. GST is filed monthly
 * unless the setting `gst.filing_frequency` says quarterly (QRMP); the quarterly GSTR-1 and GSTR-3B
 * days come from Settings (`gst.qrmp_days`), entered by the owner from the CA, never built in.
 */
/**
 * Pass 10, 4.6 (research A5): the quarterly TDS statement and the certificate under both names. The
 * labels change to the 2025 Act numbers only once the CA confirms them.
 */
export const TDS_STATEMENT_FORM_NOTE = "Form 26Q (may now be Form 140 under the Income-tax Act 2025). CA to confirm.";
export const TDS_CERTIFICATE_FORM_NOTE = "Form 16A (may now be Form 131 under the Income-tax Act 2025). CA to confirm.";

export const COMPLIANCE_KINDS = ["tds_deposit", "gstr1", "gstr3b", "tds_return", "iff", "tds_certificate", "advance_tax"] as const;
export type ComplianceKind = (typeof COMPLIANCE_KINDS)[number];
/** Kinds marked with a filing record (a TDS certificate is marked given one by one instead). */
export const FILING_KINDS = ["tds_deposit", "gstr1", "gstr3b", "tds_return", "iff", "advance_tax"] as const satisfies readonly ComplianceKind[];
export const COMPLIANCE_KIND_LABEL: Record<ComplianceKind, string> = {
  tds_deposit: "TDS deposit",
  gstr1: "GSTR-1",
  gstr3b: "GSTR-3B",
  tds_return: "TDS statement: " + TDS_STATEMENT_FORM_NOTE,
  iff: "Invoice furnishing (IFF)",
  tds_certificate: "TDS certificates: " + TDS_CERTIFICATE_FORM_NOTE,
  advance_tax: "Advance tax. CA to confirm for the firm.",
};
/** A short name for lists, without the note that the long label carries. */
export const COMPLIANCE_KIND_SHORT: Record<ComplianceKind, string> = {
  tds_deposit: "TDS deposit",
  gstr1: "GSTR-1",
  gstr3b: "GSTR-3B",
  tds_return: "TDS statement (26Q / 140)",
  iff: "IFF",
  tds_certificate: "TDS certificates (16A / 131)",
  advance_tax: "Advance tax",
};
export const COMPLIANCE_NOTE = "GST filing monthly or quarterly as set in Settings. CA to confirm.";
/** Every TDS label carries this until the CA maps the 1961 sections to the 2025 Act. */
export const TDS_SECTION_393_NOTE = "CA to confirm: Income-tax Act 2025 section 393 mapping";
/** Shown on a quarterly GST return whose day is not entered yet. */
export const QRMP_DAYS_MISSING = "Enter the quarterly days in Settings";

export const GST_FILING_FREQUENCIES = ["monthly", "quarterly"] as const;
export type GstFilingFrequency = (typeof GST_FILING_FREQUENCIES)[number];
/** Days of the month after a quarter on which quarterly GSTR-1 and GSTR-3B fall due (from the CA). */
export interface QrmpDays {
  gstr1: number | null;
  gstr3b: number | null;
}
export const qrmpDaysSchema = z
  .object({ gstr1: z.number().int().min(1).max(28).nullable(), gstr3b: z.number().int().min(1).max(28).nullable() })
  .strict();

export interface DueOptions {
  frequency?: GstFilingFrequency;
  qrmpDays?: QrmpDays;
}

export interface DueItem {
  kind: ComplianceKind;
  /** YYYY-MM for a month, YYYY-Qn (financial-year quarter, Q1 = April to June) for a quarter. */
  period: string;
  /** Null when the day is still to be entered in Settings (see `note`). */
  dueOn: string | null;
  note?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The month after a YYYY-MM. */
export function nextMonth(period: string): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}

/** The financial-year quarter of a month: 2026-12 → 2026-Q3, 2027-02 → 2026-Q4. */
export function fyQuarterOf(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const fy = m >= 4 ? y : y - 1;
  return `${fy}-Q${Math.floor(((m + 8) % 12) / 3) + 1}`;
}

/** 1, 2 or 3: the month's place in its financial-year quarter. */
const placeInQuarter = (month: string) => ((Number(month.slice(5, 7)) + 8) % 12) % 3 + 1;

/** Quarterly TDS statement due dates: Q1 31 July, Q2 31 October, Q3 31 January, Q4 31 May. */
function tdsReturnDue(quarter: string): string {
  const fy = Number(quarter.slice(0, 4));
  return { Q1: `${fy}-07-31`, Q2: `${fy}-10-31`, Q3: `${fy + 1}-01-31`, Q4: `${fy + 1}-05-31` }[quarter.slice(5) as "Q1"]!;
}

/** TDS certificates to the deductees: Q1 15 August, Q2 15 November, Q3 15 February, Q4 15 June. */
export function tdsCertificateDue(quarter: string): string {
  const fy = Number(quarter.slice(0, 4));
  return { Q1: `${fy}-08-15`, Q2: `${fy}-11-15`, Q3: `${fy + 1}-02-15`, Q4: `${fy + 1}-06-15` }[quarter.slice(5) as "Q1"]!;
}

/**
 * Due dates for a month's returns and deposits, by date where known:
 * - TDS deposit on the 7th of the next month (30 April for March, as the TDS register has it);
 * - in the last month of a financial-year quarter, the quarter's TDS statement (26Q);
 * - monthly GST: GSTR-1 on the 11th and GSTR-3B on the 20th of the next month;
 * - quarterly GST (QRMP): IFF by the 13th for the first two months of the quarter, and the
 *   quarter's GSTR-1 and GSTR-3B on the days in Settings, or with no date and a note to enter them.
 */
export function dueDates(period: string, opts: DueOptions = {}): DueItem[] {
  const next = nextMonth(period);
  const march = period.endsWith("-03");
  const out: DueItem[] = [{ kind: "tds_deposit", period, dueOn: march ? `${next}-30` : `${next}-07` }];
  const place = placeInQuarter(period);
  const quarter = fyQuarterOf(period);
  if (opts.frequency === "quarterly") {
    if (place < 3) out.push({ kind: "iff", period, dueOn: `${next}-13` });
    else {
      for (const kind of ["gstr1", "gstr3b"] as const) {
        const day = opts.qrmpDays?.[kind] ?? null;
        out.push(day === null ? { kind, period: quarter, dueOn: null, note: QRMP_DAYS_MISSING } : { kind, period: quarter, dueOn: `${next}-${pad(day)}` });
      }
    }
  } else {
    out.push({ kind: "gstr1", period, dueOn: `${next}-11` }, { kind: "gstr3b", period, dueOn: `${next}-20` });
  }
  if (place === 3) {
    out.push({ kind: "tds_return", period: quarter, dueOn: tdsReturnDue(quarter) });
    // Pass 10, 4.6: the quarter's certificates, given once the statement is filed.
    out.push({ kind: "tds_certificate", period: quarter, dueOn: tdsCertificateDue(quarter) });
    // Pass 10, 4.7: the advance tax instalment on the 15th of June, September, December and March.
    out.push({ kind: "advance_tax", period: quarter, dueOn: `${period}-15` });
  }
  return out;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const QUARTER_MONTHS: Record<string, [string, string, number]> = { Q1: ["Apr", "Jun", 0], Q2: ["Jul", "Sep", 0], Q3: ["Oct", "Dec", 0], Q4: ["Jan", "Mar", 1] };

/** "Nov 2026" for 2026-11; "Oct to Dec 2026 (Q3)" for the financial-year quarter 2026-Q3. */
export function periodLabel(period: string): string {
  const y = Number(period.slice(0, 4));
  const q = QUARTER_MONTHS[period.slice(5)];
  if (q) return `${q[0]} to ${q[1]} ${y + q[2]} (${period.slice(5)})`;
  return `${MONTH_NAMES[Number(period.slice(5, 7)) - 1]} ${y}`;
}

/** A filing period: a month (YYYY-MM) or a financial-year quarter (YYYY-Qn). */
export const filingPeriodSchema = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2]|Q[1-4])$/, "Enter a month as YYYY-MM or a quarter as YYYY-Q1 to Q4");

/** Months from `from` to `to`, both YYYY-MM, inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 600; m = nextMonth(m)) out.push(m);
  return out;
}

export const complianceFilingSchema = z
  .object({
    kind: z.enum(COMPLIANCE_KINDS).refine((k) => k !== "tds_certificate", "Mark each certificate as given"),
    period: filingPeriodSchema,
    filedOn: dateSchema,
    /** The ARN of a return, the challan (CIN) of a deposit, or the token number of a TDS statement. */
    reference: z.string().trim().min(3, "Enter the ARN, challan or token number").max(60),
  })
  .strict();
export type ComplianceFilingInput = z.infer<typeof complianceFilingSchema>;

/** The owner corrects a filing marked with a wrong ARN, challan or date (review M-14). */
export const complianceFilingCorrectSchema = z
  .object({
    filedOn: dateSchema,
    reference: z.string().trim().min(3, "Enter the ARN or challan number").max(60),
    reason: z.string().trim().min(3, 'Say why it is being corrected').max(300),
  })
  .strict();
export type ComplianceFilingCorrectInput = z.infer<typeof complianceFilingCorrectSchema>;

/** The owner removes a filing marked by mistake, so it can be marked again (review M-14). */
export const complianceFilingRemoveSchema = z.object({ reason: z.string().trim().min(3, 'Say why it is being removed').max(300) }).strict();


// --- Pass 10, 4.6 (research A5): TDS certificates given to deductees ----------------------------

export const tdsCertificateQuarterSchema = z.object({ quarter: z.string().regex(/^[0-9]{4}-Q[1-4]$/, "Enter a quarter as YYYY-Q1 to Q4") }).strict();
/** A certificate given: the date and the file in Documents (the API checks the file). */
export const tdsCertificateGivenSchema = z
  .object({ givenOn: dateSchema, documentId: z.string().uuid().nullish() })
  .strict();
export type TdsCertificateGiven = z.infer<typeof tdsCertificateGivenSchema>;

// --- Pass 10, 4.7 (research D1): advance tax and the firm's own dates ---------------------------

/** The year's advance tax estimate typed from the CA (setting `tax.advance_tax_estimate`). */
export const advanceTaxEstimateSchema = z
  .object({ fy: z.string().regex(/^[0-9]{2}-[0-9]{2}$/, "Enter the year as 26-27"), paise: z.number().int().min(0).max(1_000_000_000_000) })
  .strict()
  .nullable();
export type AdvanceTaxEstimate = z.infer<typeof advanceTaxEstimateSchema>;
export const ADVANCE_TAX_NO_ESTIMATE = "Enter the CA's estimate in Settings";
export const ADVANCE_TAX_NOT_NEEDED = "Not needed below ₹10,000";
/** Below this yearly estimate no advance tax is due (₹10,000). */
const ADVANCE_TAX_FLOOR_PAISE = 1_000_000;
/** The cumulative share due by each instalment: 15%, 45%, 75% and 100%. */
const ADVANCE_TAX_SHARE = { Q1: 15, Q2: 45, Q3: 75, Q4: 100 } as const;
/** "2026-Q3" → "26-27". */
export const fyOfQuarter = (quarter: string) => {
  const y = Number(quarter.slice(0, 4));
  return `${pad(y % 100)}-${pad((y + 1) % 100)}`;
};

/**
 * The cumulative advance tax due by a quarter's instalment, from the CA's yearly estimate. The app
 * works out no tax: with no estimate for that year there is no amount, only a note.
 */
export function advanceTaxDue(quarter: string, estimate: AdvanceTaxEstimate | undefined): { amountPaise: number | null; note?: string } {
  if (!estimate || estimate.fy !== fyOfQuarter(quarter)) return { amountPaise: null, note: ADVANCE_TAX_NO_ESTIMATE };
  if (estimate.paise < ADVANCE_TAX_FLOOR_PAISE) return { amountPaise: null, note: ADVANCE_TAX_NOT_NEEDED };
  const share = ADVANCE_TAX_SHARE[quarter.slice(5) as keyof typeof ADVANCE_TAX_SHARE];
  return { amountPaise: Math.round((estimate.paise * share) / 100) };
}

/** A date of the firm's own (the audit, the income-tax return, the GST annual return). */
export const ownDateSchema = z
  .object({
    title: z.string().trim().min(3, "Enter a name of 3 to 120 characters").max(120),
    dueOn: dateSchema,
    note: z.string().trim().max(300).nullish(),
  })
  .strict();
export type OwnDateInput = z.infer<typeof ownDateSchema>;
/** An own date done: the date and a note (the API asks for the note with OWN_DATE_NEEDS_NOTE). */
export const ownDateDoneSchema = z
  .object({ doneOn: dateSchema, note: z.string().trim().max(300).nullish() })
  .strict();
export type OwnDateDone = z.infer<typeof ownDateDoneSchema>;
