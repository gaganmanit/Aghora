import { z } from "zod";
import { dateSchema, monthSchema } from "./schemas/accounting";

/**
 * Pass 8, 4.6 (research D2): monthly return and deposit due dates. Shared by the due-date list,
 * its escalation source and the Month close dashboard (4.8). Monthly filing is assumed: quarterly
 * (QRMP) GST and quarterly TDS returns are not covered. CA to confirm the firm's frequency.
 */
export const COMPLIANCE_KINDS = ["tds_deposit", "gstr1", "gstr3b"] as const;
export type ComplianceKind = (typeof COMPLIANCE_KINDS)[number];
export const COMPLIANCE_KIND_LABEL: Record<ComplianceKind, string> = {
  tds_deposit: "TDS deposit",
  gstr1: "GSTR-1",
  gstr3b: "GSTR-3B",
};
export const COMPLIANCE_NOTE = "Monthly filing assumed. CA to confirm.";
/** Every TDS label carries this until the CA maps the 1961 sections to the 2025 Act. */
export const TDS_SECTION_393_NOTE = "CA to confirm: Income-tax Act 2025 section 393 mapping";

export interface DueItem {
  kind: ComplianceKind;
  period: string;
  dueOn: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The month after a YYYY-MM. */
export function nextMonth(period: string): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}

/**
 * Due dates for a month's returns and deposits: TDS deposit on the 7th of the next month (30 April
 * for March, as the TDS register has it), GSTR-1 on the 11th and GSTR-3B on the 20th of the next
 * month. Ordered by date.
 */
export function dueDates(period: string): DueItem[] {
  const next = nextMonth(period);
  const march = period.endsWith("-03");
  return [
    { kind: "tds_deposit", period, dueOn: march ? `${next}-30` : `${next}-07` },
    { kind: "gstr1", period, dueOn: `${next}-11` },
    { kind: "gstr3b", period, dueOn: `${next}-20` },
  ];
}

/** Months from `from` to `to`, both YYYY-MM, inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 600; m = nextMonth(m)) out.push(m);
  return out;
}

export const complianceFilingSchema = z
  .object({
    kind: z.enum(COMPLIANCE_KINDS),
    period: monthSchema,
    filedOn: dateSchema,
    /** The ARN of a return or the challan (CIN) of a deposit. */
    reference: z.string().trim().min(3, "Enter the ARN or challan number").max(60),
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

