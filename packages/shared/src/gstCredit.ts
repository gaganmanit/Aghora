import { z } from "zod";

/**
 * Pass 10, 1.3 and 1.5 (research A1, A3): GST credit carried between months, the portal's
 * figure, and the set-off journal and GST payment after GSTR-3B is filed.
 */

const month = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, "Enter a month as YYYY-MM");
const paise = z.number().int().min(0).max(10_000_000_000_000);

/** Value of setting `gst.itc_opening`: the credit on the portal when the books start, and its month. */
export const gstItcOpeningSchema = z
  .object({ month, cgstPaise: paise, sgstPaise: paise, igstPaise: paise })
  .strict();
export type GstItcOpening = z.infer<typeof gstItcOpeningSchema>;

/** PUT /api/gst/portal-credit/:period: the electronic credit ledger's closing balance, as on the portal. */
export const gstPortalCreditSchema = z.object({ cgstPaise: paise, sgstPaise: paise, igstPaise: paise }).strict();
export type GstPortalCredit = z.infer<typeof gstPortalCreditSchema>;

/** Shown beside the books' carried credit and the portal's figure. */
export const GST_PORTAL_NOTE = "The portal's ledger is the truth. CA to confirm.";
