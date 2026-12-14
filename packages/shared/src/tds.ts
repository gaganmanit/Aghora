import { roundDiv } from "./money";

/** TDS on a base amount, rounded half-up to the paisa. `bps` is basis points (100 = 1%). */
export function tdsAmount(basePaise: number, bps: number): number {
  if (!Number.isSafeInteger(basePaise) || basePaise < 0) throw new RangeError("basePaise must be a non-negative integer");
  if (!Number.isSafeInteger(bps) || bps < 0) throw new RangeError("bps must be a non-negative integer");
  return roundDiv(BigInt(basePaise) * BigInt(bps), 10000n);
}
