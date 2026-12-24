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

/** POST /api/gst/set-off: the month whose GSTR-3B is filed. */
export const gstSetOffSchema = z.object({ period: month }).strict();

/** POST /api/gst/set-off/:period/payment: the challan as paid on the portal. */
export const gstPaymentSchema = z
  .object({
    bankAccountId: z.string().uuid(),
    cpin: z.string().trim().regex(/^[0-9]{14}$/, "The CPIN has 14 digits"),
    cin: z.string().trim().min(3, "Enter the CIN from the challan").max(40),
    challanDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the challan date"),
  })
  .strict();
export type GstPayment = z.infer<typeof gstPaymentSchema>;

/** Shown beside Set off and pay. */
export const GST_SET_OFF_NOTE = "Copy what the portal did. CA to confirm.";

/** Review I-6: the order the set-off uses credit in (Rule 88A), shown with the steps. */
export const GST_SET_OFF_ORDER_NOTE =
  "IGST credit is used in full first, against IGST and then CGST and SGST, before any CGST or SGST credit (Rule 88A). The split of IGST credit between CGST and SGST: CA to confirm.";
