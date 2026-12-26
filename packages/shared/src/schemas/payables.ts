import { z } from "zod";
import { dateSchema } from "./accounting";

/**
 * Pass 8, 1.2: paying a supplier's or contractor's bill from its page. A payment settles the
 * party's oldest open bill first (first in, first out), whichever page it is made from.
 */
export const PAYABLE_KINDS = ["purchase_bill", "ra_bill"] as const;
export type PayableKind = (typeof PAYABLE_KINDS)[number];

export const PAY_STATUSES = ["unpaid", "part_paid", "paid"] as const;
export type PayStatus = (typeof PAY_STATUSES)[number];

/** What a bill still needs: its amount, what is open on it, payment vouchers waiting, and what Pay would pay now. */
export interface Payable {
  docPaise: number;
  openPaise: number;
  waitingPaise: number;
  payNowPaise: number;
  status: PayStatus;
}

/** POST /api/purchase-bills/:id/pay (and RA bills, Group 3). Without an amount, it pays what can be paid now. */
export const payablePaySchema = z
  .object({
    date: dateSchema,
    cashBankAccountId: z.string().uuid(),
    amountPaise: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    instrumentRef: z.string().trim().min(1).max(40).nullish(),
  })
  .strict();
export type PayablePay = z.infer<typeof payablePaySchema>;

/** GET /api/payables/due?days=7 */
export const payablesDueQuery = z.object({ days: z.coerce.number().int().min(0).max(365).default(7) });

/** The note every pay screen shows: a payment is set against the oldest bill first. */
export const PAY_FIFO_NOTE = "Paid by earlier payments first, oldest bill first.";

/** "Unpaid", "Part paid (₹34,000 left)" or "Paid". */
export function payStatusLabel(status: PayStatus, openRupees: string): string {
  return status === "paid" ? "Paid" : status === "unpaid" ? "Unpaid" : `Part paid (${openRupees} left)`;
}
