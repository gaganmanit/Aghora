import { z } from "zod";
import { panOfGstin } from "../gstin";
import { ERROR_MESSAGES } from "../messages";

/** Pass 11, 1.3: the firm's TAN, quoted on TDS statements, challans and certificates. */
export const TAN_RE = /^[A-Z]{4}[0-9]{5}[A-Z]$/;
export const tanSchema = z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.string().regex(TAN_RE, ERROR_MESSAGES.TAN_INVALID));

/** The settings screen's label for the TAN (CA to confirm the provision). */
export const TAN_LABEL = "TAN (quoted on TDS statements, challans and certificates). CA to confirm the provision of the Income-tax Act 2025.";
/** Asked once on the TDS screens while the TAN is empty. */
export const TAN_MISSING = "Enter the firm's TAN in Settings.";

/** The refusal when the firm's PAN is not the one inside its GSTIN; null when they agree or one is empty. */
export function companyPanMismatch(pan: string | null | undefined, gstin: string | null | undefined): string | null {
  if (!pan || !gstin) return null;
  const inGstin = panOfGstin(gstin);
  return pan.trim().toUpperCase() === inGstin ? null : ERROR_MESSAGES.GSTIN_PAN_MISMATCH(inGstin);
}
