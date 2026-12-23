import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ERROR_MESSAGES, milliToQty, qtyToMilli, tdsSectionLabel, trimQty } from '@aghora/shared';
import { rupeesText } from '../alerts/text.js';
import { requireRole } from '../auth/guard.js';
import { payableFor } from '../bills/payables.js';
import type { DbOrTx } from '../db/client.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { getRaBill } from './ra-bills.js';
import { getWorkOrder } from './work-orders.js';

const idParams = z.object({ id: z.string().uuid() });
const woShareQuery = z.object({ rates: z.enum(['0', '1']).optional() });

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
export async function workOrderShareText(db: DbOrTx, id: string, withRates: boolean): Promise<{ phone: string | null; text: string }> {
  const wo = await getWorkOrder(db, id);
  if (wo.status !== 'posted') throw new DomainError('WO_NOT_ISSUED', 409, ERROR_MESSAGES.WO_NOT_ISSUED);
  const dates = [wo.startDate ? `Start ${indianDate(wo.startDate)}` : '', wo.endDate ? `finish by ${indianDate(wo.endDate)}` : ''].filter(Boolean).join(', ');
  const lines = wo.items.map((i, n) => `${n + 1}. ${i.description}: ${qty(i.qty)} ${i.uom}${withRates ? ` at ${rupeesText(i.ratePaise)} per ${i.uom}` : ''}`);
  const text = [
    `Work order ${wo.docNo} from ${await companyName(db)}`,
    `Site: ${wo.site.code} ${wo.site.name}`,
    `Work: ${wo.title}`,
    ...(dates ? [dates.charAt(0).toUpperCase() + dates.slice(1)] : []),
    ...lines,
  ].join('\n');
  return { phone: wo.contractor.phone ?? null, text };
}

/**
 * Pass 9, 3.3: the summary sent with an approved RA bill: gross, GST, retention, advance
 * recovered, other deductions, TDS (with the section 393 note), the net, and "Paid" or "To be
 * paid ₹x" from the first-in-first-out allocation (payableFor).
 */
export async function raBillShareText(db: DbOrTx, id: string): Promise<{ phone: string | null; text: string }> {
  const ra = await getRaBill(db, id);
  if (ra.status !== 'posted') throw new DomainError('RA_NOT_POSTED', 409, ERROR_MESSAGES.RA_NOT_POSTED);
  const due = await payableFor(db, 'ra_bill', id);
  const gst = ra.cgstPaise + ra.sgstPaise + ra.igstPaise;
  const rows: string[] = [
    `RA bill ${ra.docNo} (running bill ${ra.raSeq}) from ${await companyName(db)}`,
    `Work order ${ra.woNo}, site ${ra.site.code} ${ra.site.name}, dated ${indianDate(ra.billDate)}`,
    `Gross: ${rupeesText(ra.grossPaise)}`,
    ...(gst > 0 ? [`GST: ${rupeesText(gst)}`] : []),
    ...(ra.retentionPaise > 0 ? [`Retention held: ${rupeesText(ra.retentionPaise)}`] : []),
    ...(ra.advanceRecoveryPaise > 0 ? [`Advance recovered: ${rupeesText(ra.advanceRecoveryPaise)}`] : []),
    ...(ra.deductionsPaise > 0 ? [`Other deductions: ${rupeesText(ra.deductionsPaise)}`] : []),
    ...(ra.tdsSection && ra.tdsPaise > 0 ? [`TDS ${tdsSectionLabel(ra.tdsSection)}: ${rupeesText(ra.tdsPaise)}`] : []),
    `Net: ${rupeesText(ra.netPayablePaise)}`,
    due.status === 'paid' ? 'Paid' : `To be paid ${rupeesText(due.openPaise)}`,
  ];
  return { phone: ra.contractor.phone ?? null, text: rows.join('\n') };
}

/** Office only; the screens put the text through share.ts (wa.me or the phone's share sheet). */
export async function contractorShareRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.get('/api/work-orders/:id/share-text', { preHandler: office }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const { rates } = woShareQuery.parse(req.query);
    return workOrderShareText(app.db, id, rates === '1');
  });

  app.get('/api/ra-bills/:id/share-text', { preHandler: office }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return raBillShareText(app.db, id);
  });
}
