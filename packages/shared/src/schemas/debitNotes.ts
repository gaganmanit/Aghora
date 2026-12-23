import { z } from "zod";
import { dateSchema } from "./accounting";
import { MAX_LINE_PAISE } from "./bills";

/** Document-number prefix of supplier debit notes (DN/26-27/00001). */
export const DEBIT_NOTE_PREFIX = "DN";

const uuid = z.string().uuid();
const qty = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : v),
  z
    .string()
    .trim()
    .regex(/^\d{1,11}(\.\d{1,3})?$/, "Quantity must be a number with up to 3 decimals")
    .refine((q) => Number(q) > 0, "Quantity must be above zero"),
);

/**
 * One line of a debit note: the bill line, and either the quantity returned (valued at the
 * bill rate, taken out of site stock) or, for a price claim, the taxable amount. GST follows
 * the bill line's rate.
 */
export const debitNoteLineSchema = z
  .object({
    billLineId: uuid,
    qty: qty.optional(),
    taxablePaise: z.number().int().min(1).max(MAX_LINE_PAISE).optional(),
  })
  .strict()
  .refine((l) => (l.qty === undefined) !== (l.taxablePaise === undefined), {
    message: "Give the quantity returned or the amount claimed",
    path: ["qty"],
  });
export type DebitNoteLine = z.infer<typeof debitNoteLineSchema>;

const fields = {
  date: dateSchema,
  reason: z.string().trim().min(3, "Say why (for example, damaged bags returned)").max(500),
  /** Pass 8, 1.3: the supplier's credit note number and date; needed before approval, optional on a draft. */
  supplierNoteNo: z.string().trim().min(1).max(40).nullish(),
  supplierNoteDate: dateSchema.nullish(),
  lines: z
    .array(debitNoteLineSchema)
    .min(1, "A debit note needs at least one line")
    .max(200)
    .refine((ls) => new Set(ls.map((l) => l.billLineId)).size === ls.length, "Each bill line can be on the note once"),
};

export const debitNoteCreateSchema = z.object({ billId: uuid, ...fields }).strict();
export type DebitNoteCreate = z.infer<typeof debitNoteCreateSchema>;

export const debitNotePatchSchema = z
  .object(fields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type DebitNotePatch = z.infer<typeof debitNotePatchSchema>;
