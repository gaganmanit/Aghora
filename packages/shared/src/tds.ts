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
