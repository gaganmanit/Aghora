import { formatINR } from "./money";

/**
 * Pass 9, 1.2 (research A1): cash limits of the Income Tax Department's "limit on cash
 * transactions" page, which still uses the 1961 Act's numbers.
 * - Section 40A(3): an expense paid in cash to one person in one day above ₹10,000 may be
 *   disallowed. The app only warns.
 * - Section 269ST: ₹2 lakh or more received in cash from one person in one day carries a
 *   penalty equal to the amount. The app refuses it unless the owner gives a reason.
 * The limits are settings (`cash.payment_day_limit_paise`, `cash.receipt_limit_paise`).
 */
export const CASH_PAYMENT_DAY_LIMIT_PAISE = 1_000_000;
export const CASH_RECEIPT_LIMIT_PAISE = 20_000_000;

export const CASH_LIMIT_NOTE =
  "Section 40A(3) and 269ST of the 1961 Act. CA to confirm the 2025 Act sections and the Rule 6DD exceptions.";

export type CashLimitKind = "payment" | "receipt";

/** What the month's list calls each kind. */
export const CASH_LIMIT_LABEL: Record<CashLimitKind, string> = {
  payment: "Over ₹10,000 in cash",
  receipt: "₹2 lakh or more received in cash",
};

export interface CashWarning {
  kind: CashLimitKind;
  partyId: string | null;
  partyName: string | null;
  date: string;
  totalPaise: number;
  limitPaise: number;
}

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, "");

/** Cash paid to one person on one day: a warning above the limit (never at it), else null. */
export function cashPaymentOverLimit(totalPaise: number, limitPaise = CASH_PAYMENT_DAY_LIMIT_PAISE): boolean {
  return totalPaise > limitPaise;
}

/** Cash received from one person on one day: refused at the limit or above. */
export function cashReceiptOverLimit(totalPaise: number, limitPaise = CASH_RECEIPT_LIMIT_PAISE): boolean {
  return totalPaise >= limitPaise;
}

/**
 * A single cash spend with no party (site cash paid to a shop): a warning above the payment limit,
 * else null. Group 3 (3.8) calls this on site cash spends.
 */
export function cashLimitForEntry(amountPaise: number, limitPaise = CASH_PAYMENT_DAY_LIMIT_PAISE): string | null {
  return cashPaymentOverLimit(amountPaise, limitPaise)
    ? `Cash spend of ${rupees(amountPaise)}, above ${rupees(limitPaise)}. This expense may be disallowed (section 40A(3), 1961 Act; CA to confirm the 2025 Act section).`
    : null;
}

/** The sentence a screen shows for one warning. */
export function cashWarningText(w: Pick<CashWarning, "kind" | "partyName" | "date" | "totalPaise" | "limitPaise">, formatDate: (iso: string) => string = (d) => d): string {
  const who = w.partyName ?? "one person";
  return w.kind === "payment"
    ? `Cash paid to ${who} on ${formatDate(w.date)}: ${rupees(w.totalPaise)}, above ${rupees(w.limitPaise)}. This expense may be disallowed (section 40A(3), 1961 Act; CA to confirm the 2025 Act section).`
    : `Cash received from ${who} on ${formatDate(w.date)}: ${rupees(w.totalPaise)}, at or above ${rupees(w.limitPaise)}. Only the owner can approve it, with a reason (section 269ST, 1961 Act; CA to confirm the 2025 Act section).`;
}
