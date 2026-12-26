import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ERROR_MESSAGES, milliToQty, qtyToMilli, tdsSectionLabel, trimQty } from '@aghora/shared';
import { rupeesText } from '../alerts/text.js';
import { requireRole } from '../auth/guard.js';
import { payableFor } from '../bills/payables.js';
import type { DbOrTx } from '../db/client.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { clipShare, pickLanguage, SHARE_LANGS, shareLangQuery, shareText, type ShareLang } from '../messages/shareTexts.js';
import { getRaBill } from './ra-bills.js';
import { getWorkOrder } from './work-orders.js';

const idParams = z.object({ id: z.string().uuid() });
const woShareQuery = z.object({ rates: z.enum(['0', '1']).optional(), lang: z.enum(SHARE_LANGS).optional() });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-12-24 → 24 Dec 2026 */
const indianDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const qty = (q: string) => trimQty(milliToQty(qtyToMilli(q)));

async function companyName(db: DbOrTx): Promise<string> {
  return (await getSetting<string | null>(db, 'company.name').catch(() => null)) || 'Aghora Buildcon';
}

/**
 * Pass 9, 3.3: the text sent with an issued work order: its number, the site, each scope line
 * with its quantity and unit, and the start and finish dates. Rates only when the office asks
 * (`withRates`). The screen keeps it within 1,000 characters (share.ts).
 */
export async function workOrderShareText(
  db: DbOrTx,
  id: string,
  withRates: boolean,
  asked?: ShareLang,
): Promise<{ phone: string | null; text: string; lang: ShareLang }> {
  const wo = await getWorkOrder(db, id);
  if (wo.status !== 'posted') throw new DomainError('WO_NOT_ISSUED', 409, ERROR_MESSAGES.WO_NOT_ISSUED);
  // Pass 13, 1.7: in the contractor's language unless the screen asks for the other one.
  const lang = await pickLanguage(db, wo.contractorId, asked);
  const dates = [
    wo.startDate ? shareText(lang, 'wo_start', { date: indianDate(wo.startDate) }) : '',
    wo.endDate ? shareText(lang, 'wo_finish', { date: indianDate(wo.endDate) }) : '',
  ].filter(Boolean).join(', ');
  const lines = wo.items.map((i, n) => {
    const values = { n: n + 1, description: i.description, qty: qty(i.qty), uom: i.uom, rate: rupeesText(i.ratePaise) };
    return shareText(lang, withRates ? 'wo_line_rate' : 'wo_line', values);
  });
  const text = [
    shareText(lang, 'wo_head', { docNo: wo.docNo ?? '', company: await companyName(db) }),
    shareText(lang, 'wo_site', { code: wo.site.code, name: wo.site.name }),
    shareText(lang, 'wo_work', { title: wo.title }),
    ...(dates ? [dates.charAt(0).toUpperCase() + dates.slice(1)] : []),
    ...lines,
  ].join('\n');
  return { phone: wo.contractor.phone ?? null, text: clipShare(text, lang), lang };
}

/**
 * Pass 9, 3.3: the summary sent with an approved RA bill: gross, GST, retention, advance
 * recovered, other deductions, TDS (with the section 393 note), the net, and "Paid" or "To be
 * paid ₹x" from the first-in-first-out allocation (payableFor).
 */
export async function raBillShareText(db: DbOrTx, id: string, asked?: ShareLang): Promise<{ phone: string | null; text: string; lang: ShareLang }> {
  const ra = await getRaBill(db, id);
  if (ra.status !== 'posted') throw new DomainError('RA_NOT_POSTED', 409, ERROR_MESSAGES.RA_NOT_POSTED);
  const lang = await pickLanguage(db, ra.contractorId, asked);
  const due = await payableFor(db, 'ra_bill', id);
  const gst = ra.cgstPaise + ra.sgstPaise + ra.igstPaise;
  const t = (key: Parameters<typeof shareText>[1], values?: Record<string, string | number>) => shareText(lang, key, values);
  const rows: string[] = [
    t('ra_head', { docNo: ra.docNo ?? '', seq: ra.raSeq, company: await companyName(db) }),
    t('ra_wo', { woNo: ra.woNo ?? '', code: ra.site.code, name: ra.site.name, date: indianDate(ra.billDate) }),
    t('ra_gross', { amount: rupeesText(ra.grossPaise) }),
    ...(gst > 0 ? [t('ra_gst', { amount: rupeesText(gst) })] : []),
    ...(ra.retentionPaise > 0 ? [t('ra_retention', { amount: rupeesText(ra.retentionPaise) })] : []),
    ...(ra.advanceRecoveryPaise > 0 ? [t('ra_advance', { amount: rupeesText(ra.advanceRecoveryPaise) })] : []),
    ...(ra.deductionsPaise > 0 ? [t('ra_deductions', { amount: rupeesText(ra.deductionsPaise) })] : []),
    ...(ra.tdsSection && ra.tdsPaise > 0 ? [t('ra_tds', { section: tdsSectionLabel(ra.tdsSection), amount: rupeesText(ra.tdsPaise) })] : []),
    t('ra_net', { amount: rupeesText(ra.netPayablePaise) }),
    due.status === 'paid' ? t('ra_paid') : t('ra_to_pay', { amount: rupeesText(due.openPaise) }),
  ];
  return { phone: ra.contractor.phone ?? null, text: clipShare(rows.join('\n'), lang), lang };
}

/** Office only; the screens put the text through share.ts (wa.me or the phone's share sheet). */
export async function contractorShareRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.get('/api/work-orders/:id/share-text', { preHandler: office }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const { rates, lang } = woShareQuery.parse(req.query);
    return workOrderShareText(app.db, id, rates === '1', lang);
  });

  app.get('/api/ra-bills/:id/share-text', { preHandler: office }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return raBillShareText(app.db, id, shareLangQuery.parse(req.query ?? {}).lang);
  });
}
