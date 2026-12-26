/**
 * Pass 9, 1.8: what a GSTIN says about itself.
 *
 * A GSTIN is the 2-digit state code, the holder's 10-character PAN, the entity number, "Z"
 * by default, and a check character. The check character here uses the common mod-36
 * method (alternate weights 1 and 2 over the first 14 characters). The GST portal pages read
 * for this pass do not publish the method, so a mismatch only warns ("check this GSTIN on
 * the GST portal") and never blocks a save.
 */
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The PAN inside a GSTIN: characters 3 to 12. */
export const panOfGstin = (gstin: string): string => gstin.trim().toUpperCase().slice(2, 12);

/** The check character the first 14 characters call for, or null if any is not 0-9 or A-Z. */
export function gstinCheckCharacter(first14: string): string | null {
  const s = first14.trim().toUpperCase();
  if (s.length !== 14) return null;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(s[i]!);
    if (v < 0) return null;
    const product = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36]!;
}

/** True when the 15th character fits the first 14 (the common mod-36 method). */
export function gstinCheckCharacterOk(gstin: string): boolean {
  const s = gstin.trim().toUpperCase();
  return s.length === 15 && gstinCheckCharacter(s.slice(0, 14)) === s[14];
}

/** The GST portal's taxpayer search, where the office confirms a GSTIN is active. */
export const GST_PORTAL_SEARCH_URL = "https://services.gst.gov.in/services/searchtp";
