import { eq } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { rupeesText } from '../alerts/text.js';
import { allocationOf } from '../bills/payables.js';
import type { DbOrTx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { clipShare, shareText, type ShareLang } from '../messages/shareTexts.js';
import { cashAccountIds } from './cashLimits.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const indianDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/**
 * Pass 9, 1.9: the WhatsApp text that tells a supplier or contractor what a posted payment
 * settled. "Paid ₹54,000 on 2 Dec 2026 by bank transfer HDFC0000123. Against: PB-12 ₹30,000,
 * PB-15 ₹24,000 of ₹40,000. Balance with us after this: ₹16,000. – Aghora Buildcon"
 * The bills come from the first-in-first-out allocation Pay uses, as of the voucher's date.
 */
export async function paymentAdvice(db: DbOrTx, voucherId: string, asked?: ShareLang): Promise<{ phone: string | null; text: string; lang: ShareLang }> {
  const a = await allocationOf(db, voucherId);
  if (!a) throw new DomainError('NO_PAYMENT_ADVICE', 404, ERROR_MESSAGES.NO_PAYMENT_ADVICE);
  const [party] = await db.select({ phone: parties.phone, language: parties.language }).from(parties).where(eq(parties.id, a.partyId));
  // Pass 13, 1.7: in the party's language unless the screen asks for the other one.
  const lang: ShareLang = asked ?? (party?.language === 'hi' ? 'hi' : 'en');
  const cash = new Set(await cashAccountIds(db));
  const ref = a.instrumentRef?.trim() ?? '';
  const how = a.creditAccountIds.some((id) => cash.has(id))
    ? shareText(lang, 'pay_cash')
    : /^\d{6}$/.test(ref) ? shareText(lang, 'pay_cheque', { ref }) : ref ? shareText(lang, 'pay_bank_ref', { ref }) : shareText(lang, 'pay_bank');
  const bills = a.settled.map((b) => {
    const values = { bill: b.docNo ?? shareText(lang, 'pay_bill_word'), settled: rupeesText(b.settledPaise), total: rupeesText(b.docPaise) };
    return shareText(lang, b.settledPaise < b.docPaise ? 'pay_bill_of' : 'pay_bill', values);
  });
  const against = a.settled.length ? shareText(lang, 'pay_against', { bills: bills.join(', ') }) : shareText(lang, 'pay_on_account');
  const company = (await getSetting<string | null>(db, 'company.name').catch(() => null)) || 'Aghora Buildcon';
  const text = shareText(lang, 'pay_advice', { paid: rupeesText(a.paidPaise), date: indianDate(a.date), how, against, balance: rupeesText(a.openAfterPaise), company });
  return { phone: party?.phone ?? null, text: clipShare(text, lang), lang };
}
