import { eq } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { rupeesText } from '../alerts/text.js';
import { allocationOf } from '../bills/payables.js';
import type { DbOrTx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { cashAccountIds } from './cashLimits.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const indianDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/**
 * Pass 9, 1.9: the WhatsApp text that tells a supplier or contractor what a posted payment
 * settled. "Paid ₹54,000 on 2 Dec 2026 by bank transfer HDFC0000123. Against: PB-12 ₹30,000,
 * PB-15 ₹24,000 of ₹40,000. Balance with us after this: ₹16,000. – Aghora Buildcon"
 * The bills come from the first-in-first-out allocation Pay uses, as of the voucher's date.
 */
export async function paymentAdvice(db: DbOrTx, voucherId: string): Promise<{ phone: string | null; text: string }> {
  const a = await allocationOf(db, voucherId);
  if (!a) throw new DomainError('NO_PAYMENT_ADVICE', 404, ERROR_MESSAGES.NO_PAYMENT_ADVICE);
  const [party] = await db.select({ phone: parties.phone }).from(parties).where(eq(parties.id, a.partyId));
  const cash = new Set(await cashAccountIds(db));
  const ref = a.instrumentRef?.trim() ?? '';
  const how = a.creditAccountIds.some((id) => cash.has(id)) ? 'cash' : /^\d{6}$/.test(ref) ? `cheque ${ref}` : ref ? `bank transfer ${ref}` : 'bank transfer';
  const against = a.settled.length
    ? ` Against: ${a.settled.map((b) => `${b.docNo ?? 'bill'} ${rupeesText(b.settledPaise)}${b.settledPaise < b.docPaise ? ` of ${rupeesText(b.docPaise)}` : ''}`).join(', ')}.`
    : ' On account.';
  const company = (await getSetting<string | null>(db, 'company.name').catch(() => null)) || 'Aghora Buildcon';
  return {
    phone: party?.phone ?? null,
    text: `Paid ${rupeesText(a.paidPaise)} on ${indianDate(a.date)} by ${how}.${against} Balance with us after this: ${rupeesText(a.openAfterPaise)}. – ${company}`,
  };
}
