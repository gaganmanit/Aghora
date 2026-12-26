import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';

/**
 * Pass 13, 1.7 (research D1): every WhatsApp text the app writes to a client, contractor,
 * supplier or labourer, in English and Hindi. Figures, dates, numbers, document numbers and the
 * firm's name are filled in as in English (Indian grouping, ₹, "7 Jan 2027"); only the words
 * around them change. Each Hindi text has exactly the placeholders of its English one (a test
 * checks it). The texts say "labour contractor" and never the other word for it, in either language.
 */
export const SHARE_LANGS = ['en', 'hi'] as const;
export type ShareLang = (typeof SHARE_LANGS)[number];

export const SHARE_TEXTS = {
  // Quotation (sales/quotations.ts).
  quote_turnkey: {
    en: 'Dear {client}, our quotation {docNo} v{version} for your {area} house{where}: {rates} per sq ft before GST. Valid till {validTill}. – {company}',
    hi: 'आदरणीय {client}, आपके {area} के घर{where} के लिए हमारा कोटेशन {docNo} v{version}: GST से पहले प्रति वर्ग फुट {rates}। {validTill} तक मान्य। – {company}',
  },
  quote_works: {
    en: 'Dear {client}, our quotation {docNo} v{version} for {trades}{where}: {total} including GST ({items}). Valid till {validTill}. – {company}',
    hi: 'आदरणीय {client}, {trades}{where} के लिए हमारा कोटेशन {docNo} v{version}: GST सहित {total} ({items})। {validTill} तक मान्य। – {company}',
  },
  quote_where: { en: ' at {place}', hi: ' ({place})' },
  quote_items_one: { en: '{n} item', hi: '{n} आइटम' },
  quote_items_many: { en: '{n} items', hi: '{n} आइटम' },
  quote_more_trades: { en: '{list} and {n} more trades', hi: '{list} और {n} अन्य काम' },
  quote_trades_count: { en: '{n} trades', hi: '{n} काम' },
  // Pass 13, 2.1: optional lines, after the total and never in it.
  quote_optional: { en: '\nOptional, not included unless you ask:\n{list}', hi: '\nवैकल्पिक, आपके कहने पर ही जोड़ा जाएगा:\n{list}' },
  quote_option: { en: '{description} {amount}', hi: '{description} {amount}' },
  // Demand (sales/demandShare.ts).
  demand: {
    en: 'Dear {client}, {what}. Amount {total} ({taxable} + GST {gst}){due}. {pay}. – {company}',
    hi: 'आदरणीय {client}, {what}। राशि {total} ({taxable} + GST {gst}){due}। {pay}। – {company}',
  },
  demand_stage: { en: 'stage {stage} of your house is done', hi: 'आपके घर का चरण {stage} पूरा हो गया है' },
  demand_extra: { en: 'your agreed extra {extra}', hi: 'आपका तय किया गया अतिरिक्त काम {extra}' },
  demand_due: { en: ', due by {date}', hi: ', {date} तक देय' },
  demand_pay: { en: 'Pay to {accountName}, A/c {accountNo}, IFSC {ifsc}{upi}', hi: 'भुगतान करें: {accountName}, खाता {accountNo}, IFSC {ifsc}{upi}' },
  demand_upi: { en: ', UPI {upi}', hi: ', UPI {upi}' },
  // Pass 13, 2.3: added after the demand text only when it goes with the UPI QR code.
  demand_scan: { en: 'Scan to pay {amount} by UPI.', hi: 'UPI से {amount} भुगतान करने के लिए स्कैन करें।' },
  // Pass 13, 2.8: money paid for the buyer, on its own line after the demand, never in its total.
  demand_pass_through: { en: 'Paid on your behalf (not part of the price): {items}. Still to pay us for these: {amount}.', hi: 'आपकी ओर से भुगतान (कीमत का हिस्सा नहीं): {items}। इनके लिए हमें अभी देना है: {amount}।' },
  demand_pass_item: { en: '{what} {amount} to {paidTo}', hi: '{what} {amount}, {paidTo} को' },
  // Wage slip (labour/wages.ts).
  wage_slip: {
    en: 'Wages {from}–{to} at {site}: {days} days, OT {ot} h, wages {wages}{paid}',
    hi: 'मज़दूरी {from}–{to}, {site}: {days} दिन, ओवरटाइम {ot} घंटे, मज़दूरी {wages}{paid}',
  },
  wage_unpaid: { en: ', not paid yet.', hi: ', अभी भुगतान नहीं हुआ।' },
  wage_paid: { en: ', advance set off {setOff}, paid {paid}{awaiting}.', hi: ', अग्रिम में से कटे {setOff}, भुगतान {paid}{awaiting}।' },
  wage_awaiting: { en: ' (payment awaiting approval)', hi: ' (भुगतान मंज़ूरी के लिए रुका है)' },
  // Payment advice (vouchers/paymentAdvice.ts).
  pay_advice: {
    en: 'Paid {paid} on {date} by {how}.{against} Balance with us after this: {balance}. – {company}',
    hi: '{date} को {how} से {paid} का भुगतान किया।{against} इसके बाद हमारे पास बाकी: {balance}। – {company}',
  },
  pay_cash: { en: 'cash', hi: 'नकद' },
  pay_cheque: { en: 'cheque {ref}', hi: 'चेक {ref}' },
  pay_bank_ref: { en: 'bank transfer {ref}', hi: 'बैंक ट्रांसफ़र {ref}' },
  pay_bank: { en: 'bank transfer', hi: 'बैंक ट्रांसफ़र' },
  pay_against: { en: ' Against: {bills}.', hi: ' इन बिलों के लिए: {bills}।' },
  pay_on_account: { en: ' On account.', hi: ' खाते में अग्रिम।' },
  pay_bill: { en: '{bill} {settled}', hi: '{bill} {settled}' },
  pay_bill_of: { en: '{bill} {settled} of {total}', hi: '{bill} {settled} ({total} में से)' },
  pay_bill_word: { en: 'bill', hi: 'बिल' },
  // Work order and RA bill to a labour contractor (contracts/contractorShare.ts).
  wo_head: { en: 'Work order {docNo} from {company}', hi: 'कार्य आदेश {docNo}, {company} की ओर से' },
  wo_site: { en: 'Site: {code} {name}', hi: 'साइट: {code} {name}' },
  wo_work: { en: 'Work: {title}', hi: 'काम: {title}' },
  wo_start: { en: 'Start {date}', hi: 'शुरू {date}' },
  wo_finish: { en: 'finish by {date}', hi: '{date} तक पूरा करें' },
  wo_line: { en: '{n}. {description}: {qty} {uom}', hi: '{n}. {description}: {qty} {uom}' },
  wo_line_rate: { en: '{n}. {description}: {qty} {uom} at {rate} per {uom}', hi: '{n}. {description}: {qty} {uom}, {rate} प्रति {uom}' },
  ra_head: { en: 'RA bill {docNo} (running bill {seq}) from {company}', hi: 'RA बिल {docNo} (चालू बिल {seq}), {company} की ओर से' },
  ra_wo: { en: 'Work order {woNo}, site {code} {name}, dated {date}', hi: 'कार्य आदेश {woNo}, साइट {code} {name}, दिनांक {date}' },
  ra_gross: { en: 'Gross: {amount}', hi: 'कुल: {amount}' },
  ra_gst: { en: 'GST: {amount}', hi: 'GST: {amount}' },
  ra_retention: { en: 'Retention held: {amount}', hi: 'रोकी गई राशि (रिटेंशन): {amount}' },
  ra_advance: { en: 'Advance recovered: {amount}', hi: 'अग्रिम की वसूली: {amount}' },
  ra_deductions: { en: 'Other deductions: {amount}', hi: 'अन्य कटौती: {amount}' },
  ra_tds: { en: 'TDS {section}: {amount}', hi: 'TDS {section}: {amount}' },
  ra_net: { en: 'Net: {amount}', hi: 'शुद्ध देय: {amount}' },
  ra_paid: { en: 'Paid', hi: 'भुगतान हो गया' },
  ra_to_pay: { en: 'To be paid {amount}', hi: 'भुगतान बाकी {amount}' },
  // Snag list to a labour contractor (quality/defects.ts).
  snag_head: { en: 'Snag list for {contractor} at {site} ({code}), {count} open:', hi: '{contractor} के लिए कमियों की सूची, {site} ({code}), {count} बाकी:' },
  snag_none: { en: 'No open snags for {contractor} at {site} ({code}).', hi: '{contractor} के लिए {site} ({code}) पर कोई कमी बाकी नहीं।' },
  snag_line: { en: '{n}. {docNo} · {unit} · {location}: {description}{by}', hi: '{n}. {docNo} · {unit} · {location}: {description}{by}' },
  snag_by: { en: ' (by {date})', hi: ' ({date} तक)' },
  snag_more: { en: '…and {n} more in the list', hi: '…और सूची में {n} और' },
  // Pass 13, 2.6: a week after a job, thanks and a request for a referral (sales/afterJob.ts).
  after_job: {
    en: 'Dear {client}, thank you for choosing {company} for {job}. We hope you are happy with the work. If you know someone who is planning to build or renovate, please share our number; we will look after them as we looked after you.{review} – {company}',
    hi: 'प्रिय {client}, {job} के लिए {company} को चुनने के लिए धन्यवाद। आशा है आप काम से संतुष्ट हैं। अगर आपके जान-पहचान में कोई घर बनवाने या मरम्मत करवाने की सोच रहा है, तो कृपया हमारा नंबर दें; हम उनका भी उतना ही ध्यान रखेंगे।{review} – {company}',
  },
  after_job_review: { en: ' A short Google review would help us too: {url}', hi: ' Google पर एक छोटा रिव्यू भी हमारी मदद करेगा: {url}' },
  after_job_works: { en: 'your {trades} work', hi: 'आपके {trades} के काम' },
  after_job_house: { en: 'your house', hi: 'आपके घर' },
  // The general cut for a long text (clipShare).
  more: { en: '…and {n} more', hi: '…और {n} और' },
} as const satisfies Record<string, Record<ShareLang, string>>;
export type ShareKey = keyof typeof SHARE_TEXTS;

/** The placeholders of a template, sorted: "{client} … {docNo}" → ["client", "docNo"]. */
export const placeholdersOf = (template: string): string[] => [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].sort();

/** One text in a language with its values filled in. */
export function shareText(lang: ShareLang, key: ShareKey, values: Record<string, string | number> = {}): string {
  return SHARE_TEXTS[key][lang].replace(/\{(\w+)\}/g, (_, name: string) => (name in values ? String(values[name]) : `{${name}}`));
}

export const SHARE_LIMIT = 1000;

/**
 * Keeps a text within `max` characters: it is cut at a line end and ends with "…and N more"
 * (in the text's language), N being the lines left out.
 */
export function clipShare(text: string, lang: ShareLang, max = SHARE_LIMIT): string {
  if (text.length <= max) return text;
  const lines = text.split('\n');
  for (let keep = lines.length - 1; keep >= 0; keep--) {
    const tail = shareText(lang, 'more', { n: lines.length - keep });
    const out = keep === 0 ? tail : `${lines.slice(0, keep).join('\n')}\n${tail}`;
    if (out.length <= max) return out;
  }
  return text.slice(0, max);
}

/** `?lang=en|hi` on a share route; without it, the party's own language. */
export const shareLangQuery = z.object({ lang: z.enum(SHARE_LANGS).optional() }).passthrough();

/** The language a party's messages go in (English for a party not found, or none). */
export async function partyLanguage(db: DbOrTx, partyId: string | null | undefined): Promise<ShareLang> {
  if (!partyId) return 'en';
  const [p] = await db.select({ language: parties.language }).from(parties).where(eq(parties.id, partyId));
  return p?.language === 'hi' ? 'hi' : 'en';
}

/** The language asked for on the route, or the party's. */
export async function pickLanguage(db: DbOrTx, partyId: string | null | undefined, asked?: ShareLang): Promise<ShareLang> {
  return asked ?? (await partyLanguage(db, partyId));
}
