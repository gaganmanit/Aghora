import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { BUYERS_MONEY_ACCOUNT, ERROR_MESSAGES, formatINR, passThroughCreateSchema, passThroughPaySchema } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { bookingExtras, bookingPassThrough, bookingStages } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { createVoucher } from '../vouchers/service.js';
import { lockBooking } from './bookings.js';
import { buyersMoneyOf } from './buyersMoney.js';
import { assertCashBank } from './commissions.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';

/**
 * Pass 13, 2.8 (research J2): money paid for the buyer. Each charge needs the buyer's written
 * authority filed in Documents under the buyer (422 AUTHORITY_NOT_FILED). The buyer's money is a
 * receipt of kind pass_through (Dr bank, Cr 2190); the payment to the registrar or board is a
 * payment voucher (Dr 2190, Cr bank) linked to the charge. Neither touches revenue, GST or the
 * agreement value. Claude's call: never on an invoice. CA to confirm which charges qualify.
 */
export async function passThroughOf(db: DbOrTx, bookingId: string) {
  const charges = await db
    .select({
      id: bookingPassThrough.id,
      what: bookingPassThrough.what,
      paidTo: bookingPassThrough.paidTo,
      amountPaise: bookingPassThrough.amountPaise,
      authorityDocumentId: bookingPassThrough.authorityDocumentId,
      authorityTitle: dmsDocuments.title,
      paidVoucherId: bookingPassThrough.paidVoucherId,
      paidVoucherNo: vouchers.docNo,
      paidStatus: vouchers.status,
      paidOn: vouchers.date,
      createdAt: bookingPassThrough.createdAt,
    })
    .from(bookingPassThrough)
    .innerJoin(dmsDocuments, eq(dmsDocuments.id, bookingPassThrough.authorityDocumentId))
    .leftJoin(vouchers, eq(vouchers.id, bookingPassThrough.paidVoucherId))
    .where(and(eq(bookingPassThrough.bookingId, bookingId), isNull(bookingPassThrough.withdrawnAt)))
    .orderBy(asc(bookingPassThrough.createdAt));
  return { charges, ...(await buyersMoneyOf(db, bookingId)) };
}

/**
 * The block a demand of booking `bookingId` shows: each charge still to be paid by the buyer,
 * under "Paid on your behalf (not part of the price)". Empty when the buyer owes nothing for them.
 */
export async function passThroughOnDemand(db: DbOrTx, invoiceId: string): Promise<{ items: Array<{ what: string; paidTo: string; amountPaise: number }>; owedPaise: number }> {
  const [stage] = await db.select({ bookingId: bookingStages.bookingId }).from(bookingStages).where(eq(bookingStages.salesInvoiceId, invoiceId));
  const [extra] = stage ? [] : await db.select({ bookingId: bookingExtras.bookingId }).from(bookingExtras).where(eq(bookingExtras.salesInvoiceId, invoiceId));
  const bookingId = stage?.bookingId ?? extra?.bookingId;
  if (!bookingId) return { items: [], owedPaise: 0 };
  const p = await passThroughOf(db, bookingId);
  if (p.owedPaise === 0) return { items: [], owedPaise: 0 };
  return { items: p.charges.map((c) => ({ what: c.what, paidTo: c.paidTo, amountPaise: c.amountPaise })), owedPaise: p.owedPaise };
}

const idParams = z.object({ id: z.string().uuid() });

export async function passThroughRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('bookings.manage')];

  app.get('/api/bookings/:id/pass-through', { preHandler: officeOnly(app) }, async (req) => passThroughOf(app.db, idParams.parse(req.params).id));

  app.get('/api/sales-invoices/:id/pass-through', { preHandler: officeOnly(app) }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [inv] = await app.db.select({ id: salesInvoices.id }).from(salesInvoices).where(eq(salesInvoices.id, id));
    if (!inv) throw notFound('Invoice');
    return passThroughOnDemand(app.db, id);
  });

  app.post('/api/bookings/:id/pass-through', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = passThroughCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      const b = await lockBooking(tx, id);
      if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
      // The buyer's written authority, filed under the buyer and not archived.
      const [doc] = await tx
        .select({ id: dmsDocuments.id })
        .from(dmsDocuments)
        .where(and(eq(dmsDocuments.id, body.authorityDocumentId), eq(dmsDocuments.partyId, b.clientPartyId), isNull(dmsDocuments.archivedAt)));
      if (!doc) throw new DomainError('AUTHORITY_NOT_FILED', 422, ERROR_MESSAGES.AUTHORITY_NOT_FILED);
      const [row] = await tx
        .insert(bookingPassThrough)
        .values({ bookingId: id, what: body.what, paidTo: body.paidTo, amountPaise: body.amountPaise, authorityDocumentId: body.authorityDocumentId, createdBy: actor.id })
        .returning({ id: bookingPassThrough.id });
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'booking_pass_through', entityId: row!.id, after: { bookingId: id, ...body } });
      return { id: row!.id };
    });
    return reply.status(201).send(out);
  });

  /** A draft payment voucher Dr 2190 (the buyer, the project), Cr bank; a repeat while it is live returns it. */
  app.post('/api/booking-pass-through/:id/pay', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = passThroughPaySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      const [first] = await tx.select({ bookingId: bookingPassThrough.bookingId }).from(bookingPassThrough).where(eq(bookingPassThrough.id, id));
      if (!first) throw notFound('Charge');
      const b = await lockBooking(tx, first.bookingId);
      const [c] = await tx.select().from(bookingPassThrough).where(eq(bookingPassThrough.id, id)).for('update');
      if (c!.withdrawnAt) throw new DomainError('PASS_THROUGH_WITHDRAWN', 409, ERROR_MESSAGES.PASS_THROUGH_WITHDRAWN);
      if (c!.paidVoucherId) {
        const [v] = await tx.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, c!.paidVoucherId));
        if (v && v.status !== 'cancelled') return { voucherId: c!.paidVoucherId, replayed: true };
      }
      await assertCashBank(tx, body.cashBankAccountId);
      const v = await createVoucher(
        tx,
        {
          type: 'payment',
          date: body.date,
          narration: `${c!.what} paid to ${c!.paidTo} for the buyer, ${b.bookingNo} (${formatINR(c!.amountPaise)}, not part of the price)`.slice(0, 300),
          projectId: b.projectId,
          lines: [
            { accountId: (await systemAccount(tx, BUYERS_MONEY_ACCOUNT)).id, partyId: b.clientPartyId, projectId: b.projectId, debitPaise: c!.amountPaise },
            { accountId: body.cashBankAccountId, creditPaise: c!.amountPaise },
          ],
        },
        actor,
        audit,
      );
      await tx.update(bookingPassThrough).set({ paidVoucherId: v.id }).where(eq(bookingPassThrough.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'pay', entity: 'booking_pass_through', entityId: id, after: { voucherId: v.id, date: body.date } });
      return { voucherId: v.id };
    });
    return reply.status('replayed' in out ? 200 : 201).send(out);
  });

  /** A charge entered by mistake, with no live payment. */
  app.post('/api/booking-pass-through/:id/withdraw', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [first] = await tx.select({ bookingId: bookingPassThrough.bookingId }).from(bookingPassThrough).where(eq(bookingPassThrough.id, id));
      if (!first) throw notFound('Charge');
      await lockBooking(tx, first.bookingId);
      const [c] = await tx.select().from(bookingPassThrough).where(eq(bookingPassThrough.id, id)).for('update');
      if (c!.withdrawnAt) return { id };
      if (c!.paidVoucherId) {
        const [v] = await tx.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, c!.paidVoucherId));
        if (v && v.status !== 'cancelled') throw new DomainError('PASS_THROUGH_PAID', 409, ERROR_MESSAGES.PASS_THROUGH_PAID);
      }
      await tx.update(bookingPassThrough).set({ withdrawnAt: new Date(), withdrawnBy: actor.id }).where(eq(bookingPassThrough.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'withdraw', entity: 'booking_pass_through', entityId: id, before: { withdrawnAt: null } });
      return { id };
    });
  });
}
