/** Amounts in words, Indian numbering (thousand, lakh, crore), as printed on tax invoices. */

const ONES = [
  "Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

/** 1-99 in words. */
function belowHundred(n: number): string {
  if (n < 20) return ONES[n]!;
  const unit = n % 10;
  return unit ? `${TENS[Math.floor(n / 10)]} ${ONES[unit]}` : TENS[Math.floor(n / 10)]!;
}

/** A positive whole number in words; above 99 crore the crores are themselves counted in lakhs and thousands. */
function wholeInWords(n: number): string {
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  if (crore) parts.push(`${wholeInWords(crore)} Crore`);
  const rest = n % 10_000_000;
  const lakh = Math.floor(rest / 100_000);
  const thousand = Math.floor((rest % 100_000) / 1_000);
  const hundred = Math.floor((rest % 1_000) / 100);
  const units = rest % 100;
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (hundred) parts.push(`${ONES[hundred]} Hundred`);
  if (units) parts.push(belowHundred(units));
  return parts.join(" ");
}

/**
 * Integer paise in words: 118000000 → "Rupees Eleven Lakh Eighty Thousand Only";
 * 1150 → "Rupees Eleven and Fifty Paise Only".
 */
export function amountInWords(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new RangeError("paise must be a non-negative integer");
  const rupees = Math.floor(paise / 100);
  const p = paise % 100;
  const r = rupees === 0 ? "Zero" : wholeInWords(rupees);
  return p ? `Rupees ${r} and ${belowHundred(p)} Paise Only` : `Rupees ${r} Only`;
}
