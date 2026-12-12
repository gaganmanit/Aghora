const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FY_RE = /^(\d{2})-(\d{2})$/;

const pad2 = (n: number) => String(n % 100).padStart(2, "0");

/** Indian financial year (1 Apr - 31 Mar) of an ISO date, as "26-27". */
export function fyOf(date: string): string {
  const m = DATE_RE.exec(date);
  if (!m) throw new RangeError(`invalid date: "${date}"`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (mo < 1 || mo > 12 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new RangeError(`invalid date: "${date}"`);
  }
  const start = mo >= 4 ? y : y - 1;
  return `${pad2(start)}-${pad2(start + 1)}`;
}

/** Inclusive ISO date range of a "26-27" financial year (21st century assumed for start year, except "99-00" -> 2099). */
export function fyRange(fy: string): { from: string; to: string } {
  const m = FY_RE.exec(fy);
  if (!m) throw new RangeError(`invalid financial year: "${fy}"`);
  const a = Number(m[1]);
  const b = Number(m[2]);
  if ((a + 1) % 100 !== b) throw new RangeError(`invalid financial year: "${fy}"`);
  const start = 2000 + a;
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
}

/** Longest allowed document number (GST invoice number rule). */
export const DOC_NUMBER_MAX_LENGTH = 16;

/** Document number such as "PV/26-27/00001" (sequence zero-padded to 5); at most 16 chars. */
export function docNumber(prefix: string, fy: string, seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 1) throw new RangeError("seq must be a positive integer");
  if (!FY_RE.test(fy)) throw new RangeError(`invalid financial year: "${fy}"`);
  const n = `${prefix}/${fy}/${String(seq).padStart(5, "0")}`;
  if (n.length > DOC_NUMBER_MAX_LENGTH) {
    throw new RangeError(`document number "${n}" is longer than ${DOC_NUMBER_MAX_LENGTH} characters`);
  }
  return n;
}
