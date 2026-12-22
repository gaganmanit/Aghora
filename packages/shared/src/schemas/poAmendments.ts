import { z } from "zod";
import { MAX_LINE_PAISE } from "./bills";

const uuid = z.string().uuid();
const bps = z.number().int().min(0).max(10000);

/** Quantity as a decimal string with up to 3 decimals, above zero. */
const qty = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : v),
  z
    .string()
    .trim()
    .regex(/^\d{1,11}(\.\d{1,3})?$/, "Quantity must be a number with up to 3 decimals")
    .refine((q) => Number(q) > 0, "Quantity must be above zero"),
);

/**
 * One line of a change to an issued purchase order: an existing line (`lineId`) with its new
 * quantity and rate, or a new line (`itemId`, and the GST rate if not the item's). Lines are
 * never removed: to stop one, set its quantity to what was received.
 */
export const poAmendLineSchema = z
  .object({
    lineId: uuid.optional(),
    itemId: uuid.optional(),
    qty,
    ratePaise: z.number().int().min(1).max(MAX_LINE_PAISE),
    gstBps: bps.optional(),
  })
  .strict()
  .refine((l) => (l.lineId ? !l.itemId && l.gstBps === undefined : !!l.itemId), {
    message: "Give the line to change, or the item of a new line",
  });
export type PoAmendLine = z.infer<typeof poAmendLineSchema>;

/** POST /api/purchase-orders/:id/amend: the change and why. It waits for approval. */
export const poAmendSchema = z
  .object({
    reason: z.string().trim().min(5, "Say why the order is changing (at least 5 letters)").max(500),
    lines: z.array(poAmendLineSchema).min(1, "Change at least one line").max(200),
  })
  .strict()
  .refine((a) => new Set(a.lines.flatMap((l) => (l.lineId ? [l.lineId] : []))).size === a.lines.filter((l) => l.lineId).length, {
    path: ["lines"],
    message: "Each line can be changed once",
  });
export type PoAmend = z.infer<typeof poAmendSchema>;

/**
 * Approve or reject a waiting change; a rejection needs a comment. `amendmentId` is the id of
 * the change the screen showed: a different change waiting now is refused (PO_AMENDMENT_CHANGED).
 */
export const poAmendmentDecisionSchema = z
  .object({ amendmentId: uuid, comment: z.string().trim().max(500).optional() })
  .strict();
