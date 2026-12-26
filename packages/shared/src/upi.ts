/**
 * Pass 13, 2.3 (research B1): a UPI payment link for a demand, as NPCI's linking specification
 * writes it: `upi://pay?pa=…&pn=…&am=43100.00&cu=INR&tn=…`. `pa` is our UPI ID, `pn` the company
 * name, `am` the amount in rupees to two decimals, and `tn` the note (the invoice number, cut to 50
 * characters). Each value is URL-encoded. No UPI ID, or nothing to pay, gives no link. A QR code of
 * it does not prove payment: the office still records the receipt and matches it to the bank.
 */
export interface UpiPay {
  /** Payee address (our UPI ID). */
  pa: string | null | undefined;
  /** Payee name. */
  pn: string;
  /** Amount in paise. */
  amountPaise: number;
  /** Note: the invoice number. */
  tn: string;
}

/** "43100.00" for 43,10,000 paise. */
export const upiAmount = (paise: number) => `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;

export function upiPayUri(p: UpiPay): string | null {
  const pa = p.pa?.trim();
  if (!pa || p.amountPaise <= 0) return null;
  const enc = (v: string) => encodeURIComponent(v);
  return `upi://pay?pa=${enc(pa)}&pn=${enc(p.pn.trim())}&am=${upiAmount(p.amountPaise)}&cu=INR&tn=${enc(p.tn.slice(0, 50))}`;
}
