import { z } from "zod";
import { dateSchema } from "./accounting";

export const VOUCHER_TYPES = ["payment", "receipt", "contra", "journal"] as const;
export type VoucherType = (typeof VOUCHER_TYPES)[number];

/** Document-number prefix of each voucher type. */
export const VOUCHER_PREFIX: Record<VoucherType, string> = { payment: "PV", receipt: "RV", contra: "CV", journal: "JV" };

const paise = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const uuid = z.string().uuid();

/** One voucher line: an account, optional party/project tags, and a debit or a credit above zero. */
export const voucherLineSchema = z
  .object({
    accountId: uuid,
    partyId: uuid.nullish(),
    projectId: uuid.nullish(),
    debitPaise: paise.optional(),
    creditPaise: paise.optional(),
    narration: z.string().trim().min(1).max(300).nullish(),
  })
  .strict()
  .refine((l) => ((l.debitPaise ?? 0) > 0) !== ((l.creditPaise ?? 0) > 0), {
    message: "Give either a debit or a credit above zero, not both",
  });
export type VoucherLine = z.infer<typeof voucherLineSchema>;

const voucherFields = {
  type: z.enum(VOUCHER_TYPES),
  date: dateSchema,
  narration: z.string().trim().min(1).max(500),
  projectId: uuid.nullish(),
  /** Pass 8, 1.1: cheque or UTR number; payment, receipt and contra only (the API refuses it on a journal). */
  instrumentRef: z.string().trim().min(1).max(40).nullish(),
  lines: z.array(voucherLineSchema).min(2, "A voucher needs at least two lines").max(200),
};

/** Total of the debit side, i.e. the voucher amount (inbox, thresholds). */
export function voucherAmountPaise(lines: ReadonlyArray<{ debitPaise?: number | null }>): number {
  return lines.reduce((sum, l) => sum + (l.debitPaise ?? 0), 0);
}

function balanced(v: { lines: ReadonlyArray<{ debitPaise?: number | null; creditPaise?: number | null }> }, ctx: z.RefinementCtx): void {
  let debit = 0n;
  let credit = 0n;
  for (const l of v.lines) {
    debit += BigInt(l.debitPaise ?? 0);
    credit += BigInt(l.creditPaise ?? 0);
  }
  if (debit !== credit) {
    ctx.addIssue({ code: "custom", path: ["lines"], message: `Debits (${debit}) do not equal credits (${credit})` });
  }
}

/**
 * A new voucher. Line amounts must balance. The cash/bank shape of each type (payment
 * credits one cash/bank account, ...) needs the chart of accounts and is checked by the API.
 */
export const voucherCreateSchema = z.object(voucherFields).strict().superRefine(balanced);
export type VoucherCreate = z.infer<typeof voucherCreateSchema>;

/** Fields to change on a draft; `lines` replaces all lines. The server re-validates the merged voucher. */
export const voucherPatchSchema = z
  .object(voucherFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type VoucherPatch = z.infer<typeof voucherPatchSchema>;

/**
 * Pass 9, 1.2: the owner's reason for approving cash of ₹2 lakh or more from one person in a day
 * (section 269ST, 1961 Act; CA to confirm the 2025 Act section). Sent with the approval.
 */
export const cashLimitReasonSchema = z.string().trim().min(3, "Give a reason of at least 3 characters").max(300);

/**
 * Pass 10, 1.7: the year-end depreciation sheet's inputs: each asset ledger's rate from the CA
 * (basis points, 0 to 100%) and the addition lines (journal line ids) taken at half the rate.
 */
export const depreciationInputSchema = z
  .object({
    rates: z
      .array(z.object({ accountId: z.string().uuid(), rateBps: z.number().int().min(0, "The rate is 0% to 100%").max(10_000, "The rate is 0% to 100%") }).strict())
      .max(200),
    halfRate: z.array(z.string().uuid()).max(2000).default([]),
  })
  .strict();
export type DepreciationInput = z.infer<typeof depreciationInputSchema>;

/** Shown on the depreciation sheet and its journal. */
export const DEPRECIATION_NOTE = "Rates, blocks and the half-year rule: CA to confirm.";
