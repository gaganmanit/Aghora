import { roundDiv } from "./money";

const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

/** A non-negative decimal (string or number) as an exact fraction `n / 10^scale`. */
function decimal(value: string | number, what: string): { n: bigint; d: bigint } {
  const m = DECIMAL_RE.exec(String(value).trim());
  if (!m) throw new RangeError(`${what} must be a non-negative decimal, not "${String(value)}"`);
  const frac = m[2] ?? "";
  return { n: BigInt(m[1]! + frac), d: 10n ** BigInt(frac.length) };
}

function count(value: number, what: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${what} must be a non-negative integer`);
  return BigInt(value);
}

export interface WageInput {
  /** Days marked present (P). */
  present: number;
  /** Days marked half (H). */
  half: number;
  /** Overtime hours, e.g. "4" or "2.5". */
  otHours: string;
  dailyRatePaise: number;
  /** Setting `labour.hours_per_day`. */
  hoursPerDay: number | string;
  /** Setting `labour.ot_multiplier`, e.g. "1" or "1.5". */
  otMultiplier: string | number;
}

export interface WageAmount {
  /** P + 0.5·H, one decimal, e.g. "6.0" or "6.5". */
  days: string;
  /** OT = otHours × rate / hoursPerDay × multiplier, rounded half up (shown separately). */
  otPaise: number;
  /** round(days × rate + OT), computed exactly and rounded half up once, at the end. */
  amountPaise: number;
}

/**
 * One labourer's wages for a period: `days = P + 0.5·H`,
 * `OT = otHours × dailyRate / hoursPerDay × otMultiplier`, `amount = round(days × rate + OT)`.
 * Exact integer maths; the only rounding (half up) is on the final amounts.
 */
export function wageAmount(input: WageInput): WageAmount {
  const halfDays = 2n * count(input.present, "present") + count(input.half, "half");
  const rate = count(input.dailyRatePaise, "dailyRatePaise");
  const ot = decimal(input.otHours, "otHours");
  const hpd = decimal(input.hoursPerDay, "hoursPerDay");
  const mult = decimal(input.otMultiplier, "otMultiplier");
  if (hpd.n === 0n) throw new RangeError("hoursPerDay must be above zero");

  // OT = (ot.n / ot.d) × rate × (mult.n / mult.d) / (hpd.n / hpd.d) = otNum / otDen
  const otNum = ot.n * rate * mult.n * hpd.d;
  const otDen = ot.d * mult.d * hpd.n;
  // amount = halfDays × rate / 2 + otNum / otDen
  const amount = roundDiv(halfDays * rate * otDen + 2n * otNum, 2n * otDen);
  return {
    days: `${halfDays / 2n}.${halfDays % 2n === 0n ? 0 : 5}`,
    otPaise: roundDiv(otNum, otDen),
    amountPaise: amount,
  };
}

const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle (haversine) distance between two points, in metres. */
export function distanceMetres(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}
