import { roundDiv } from "./money";
import { TDS_SECTION_393_NOTE } from "./compliance";
import { TDS_SECTION_LABEL } from "./schemas/bills";

/** TDS on a base amount, rounded half-up to the paisa. `bps` is basis points (100 = 1%). */
export function tdsAmount(basePaise: number, bps: number): number {
  if (!Number.isSafeInteger(basePaise) || basePaise < 0) throw new RangeError("basePaise must be a non-negative integer");
  if (!Number.isSafeInteger(bps) || bps < 0) throw new RangeError("bps must be a non-negative integer");
  return roundDiv(BigInt(basePaise) * BigInt(bps), 10000n);
}

/**
 * Pass 9, 1.3: every TDS section the app names carries the section 393 note until the CA maps
 * the 1961 Act sections to the Income-tax Act 2025. A setting key such as "194C-IND" shows the
 * readable name the bill form uses.
 */
export function tdsSectionLabel(section: string): string {
  const name = (TDS_SECTION_LABEL as Record<string, string>)[section] ?? section;
  return `${name} (${TDS_SECTION_393_NOTE})`;
}

/** Pass 12, 4.5: the 194C limits in Settings say whether TDS may be due. A warning only: the bill still deducts at the section's rate. */
export const TDS_LIMIT_BELOW_NOTE = "Below the 194C limits in Settings: TDS may not be due on this bill.";
export const TDS_LIMIT_PAST_YEAR_NOTE = "This bill takes the year past the limit in Settings: TDS applies.";
/** What the settings screen says beside the two limits. */
export const TDS_LIMITS_SETTINGS_NOTE = "Fill only after the CA confirms. CA to confirm: Income-tax Act 2025 section 393 mapping.";

/**
 * The note for a 194C bill against the limits in Settings (`tds.194c_single_limit_paise`,
 * `tds.194c_year_limit_paise`), or null. `yearGrossPaise` is the gross of the contractor's posted
 * bills in the bill date's financial year before this one. Nothing is deducted differently.
 */
export function tdsLimitNote(f: {
  section: string | null | undefined;
  billGrossPaise: number;
  yearGrossPaise: number;
  singleLimitPaise: number | null | undefined;
  yearLimitPaise: number | null | undefined;
}): string | null {
  if (!f.section?.startsWith("194C")) return null;
  if (f.singleLimitPaise == null || f.yearLimitPaise == null) return null;
  const withThis = f.yearGrossPaise + f.billGrossPaise;
  if (f.billGrossPaise <= f.singleLimitPaise && withThis <= f.yearLimitPaise) return TDS_LIMIT_BELOW_NOTE;
  if (f.yearGrossPaise <= f.yearLimitPaise && withThis > f.yearLimitPaise) return TDS_LIMIT_PAST_YEAR_NOTE;
  return null;
}
