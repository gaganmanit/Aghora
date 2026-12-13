import { z } from "zod";
import { fyOf } from "../fy";

/**
 * Series of every reversal entry (cancel of a posted document): REV/{FY}/{seq}, gapless per FY.
 * Reversals never take a number from the original document's series, so posted series
 * (e.g. the sales-invoice register) stay gapless.
 */
export const REVERSAL_PREFIX = "REV";

/** Comma list of party types, as stored in accounts.control_party_type. */
export const CONTROL_PARTY_TYPE_RE =
  /^(client|vendor|contractor|labour|partner)(,(client|vendor|contractor|labour|partner))*$/;

/** A new ledger (never a group) under an existing group account. Kind is inherited from the group. */
export const accountCreateSchema = z
  .object({
    code: z.string().trim().regex(/^[0-9]{4,6}$/, "Code must be 4 to 6 digits"),
    name: z.string().trim().min(1).max(150),
    parentId: z.string().uuid(),
    isCashBank: z.boolean().default(false),
    requiresProject: z.boolean().default(false),
    controlPartyType: z
      .string()
      .trim()
      .regex(CONTROL_PARTY_TYPE_RE, "Comma list of client, vendor, contractor, labour, partner")
      .nullish(),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.isCashBank && a.controlPartyType) {
      ctx.addIssue({ code: "custom", path: ["controlPartyType"], message: "A cash or bank account cannot be a party control account" });
    }
  });
export type AccountCreate = z.infer<typeof accountCreateSchema>;

/** A calendar date as "YYYY-MM-DD". */
export const dateSchema = z.string().refine((d) => {
  try {
    fyOf(d);
    return true;
  } catch {
    return false;
  }
}, "Date must be a real date as YYYY-MM-DD");

/** Calendar months must also be usable as ledger dates. */
export const monthSchema = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, "Month must be YYYY-MM")
  .refine((month) => dateSchema.safeParse(`${month}-01`).success, "Month must be a valid calendar month");
