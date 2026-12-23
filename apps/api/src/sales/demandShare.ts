import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, formatINR } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { parties } from '../db/schema/masters.js';
import { bookingExtras, bookingStages } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { notFound, officeOnly } from './common.js';

/** Our bank account for clients' payments (setting `company.client_bank`). */
export interface ClientBank {
  accountName: string;
  accountNo: string;
  ifsc: string;
  bankName?: string;
  upiId?: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
/** ₹5,31,000 (whole rupees without ".00"). */
const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

/**
 * Pass 9, 2.4 (research B2): the WhatsApp text of a posted demand, with our bank details:
 * "Dear {client}, stage {name} of your house is done. Amount ₹{total} (₹{taxable} + GST ₹{gst}),
 * due by {date}. Pay to {account name}, A/c {no}, IFSC {ifsc}{, UPI {id}}. – {company}".
 * An agreed extra reads "your agreed extra {description}". A draft gets INVOICE_NOT_POSTED, an
 * invoice not raised from a booking NOT_A_DEMAND, and no bank details CLIENT_BANK_MISSING.
 */
export async function demandShareText(db: DbOrTx, invoiceId: string): Promise<{ phone: string | null; text: string }> {
  const [inv] = await db
    .select({ id: salesInvoices.id, status: salesInvoices.status, partyId: salesInvoices.partyId, taxablePaise: salesInvoices.taxablePaise, totalPaise: salesInvoices.totalPaise })
    .from(salesInvoices)
    .where(eq(salesInvoices.id, invoiceId));
  if (!inv) throw notFound('Invoice');
  const [stage] = await db.select({ name: bookingStages.name, dueDate: bookingStages.dueDate }).from(bookingStages).where(eq(bookingStages.salesInvoiceId, invoiceId));
  const [extra] = stage ? [] : await db.select({ description: bookingExtras.description, dueDate: bookingExtras.dueDate }).from(bookingExtras).where(eq(bookingExtras.salesInvoiceId, invoiceId));
  if (!stage && !extra) throw new DomainError('NOT_A_DEMAND', 404, ERROR_MESSAGES.NOT_A_DEMAND);
  if (inv.status !== 'posted') throw new DomainError('INVOICE_NOT_POSTED', 409, ERROR_MESSAGES.INVOICE_NOT_POSTED);
  const bank = await getSetting<ClientBank | null>(db, 'company.client_bank').catch(() => null);
  if (!bank) throw new DomainError('CLIENT_BANK_MISSING', 409, ERROR_MESSAGES.CLIENT_BANK_MISSING);
  const [client] = await db.select({ name: parties.name, phone: parties.phone }).from(parties).where(eq(parties.id, inv.partyId));
  const company = (await getSetting<string | null>(db, 'company.name').catch(() => null)) || 'Aghora Buildcon';
  const what = stage ? `stage ${stage.name} of your house is done` : `your agreed extra ${extra!.description}`;
  const due = stage?.dueDate ?? extra?.dueDate ?? null;
  const gst = inv.totalPaise - inv.taxablePaise;
  const pay = `Pay to ${bank.accountName}, A/c ${bank.accountNo}, IFSC ${bank.ifsc}${bank.upiId ? `, UPI ${bank.upiId}` : ''}`;
  const text = `Dear ${client!.name}, ${what}. Amount ${rupees(inv.totalPaise)} (${rupees(inv.taxablePaise)} + GST ${rupees(gst)})${due ? `, due by ${longDate(due)}` : ''}. ${pay}. – ${company}`;
  return { phone: client!.phone, text };
}

export async function demandShareRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/sales-invoices/:id/demand-text', { preHandler: officeOnly(app) }, async (req) =>
    demandShareText(app.db, z.object({ id: z.string().uuid() }).parse(req.params).id));
}
