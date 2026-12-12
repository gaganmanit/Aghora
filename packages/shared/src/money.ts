/** Integer divide n/d rounding half up (for non-negative n, positive d). Result must fit a safe integer. */
export function roundDiv(n: bigint, d: bigint): number {
  if (n < 0n || d <= 0n) throw new RangeError("roundDiv needs n >= 0 and d > 0");
  const q = (2n * n + d) / (2n * d);
  if (q > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("amount too large");
  return Number(q);
}

const RUPEES_RE = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

/** Parse a rupee string such as "1,23,456.78" into integer paise. Max 2 decimals. */
export function rupeesToPaise(r: string): number {
  const s = r.trim().replace(/,/g, "");
  const m = RUPEES_RE.exec(s);
  if (!m) throw new RangeError(`invalid rupee amount: "${r}"`);
  const [, sign, whole, frac = ""] = m;
  const paise = BigInt(whole!) * 100n + BigInt(frac.padEnd(2, "0"));
  if (paise > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("amount too large");
  const n = Number(paise);
  return sign && n !== 0 ? -n : n; // "-0" is 0, never -0
}

/** Group digits Indian style: last three, then pairs. */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const head = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${head},${digits.slice(-3)}`;
}

/** Format integer paise as "₹1,23,456.78"; negatives as "-₹1,234.00". */
export function formatINR(paise: number): string {
  if (!Number.isSafeInteger(paise)) throw new RangeError("paise must be an integer");
  const abs = BigInt(Math.abs(paise));
  const rupees = (abs / 100n).toString();
  const p = (abs % 100n).toString().padStart(2, "0");
  return `${paise < 0 ? "-" : ""}₹${groupIndian(rupees)}.${p}`;
}
