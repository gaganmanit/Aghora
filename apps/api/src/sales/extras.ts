import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  bookingExtraAgreeSchema,
  bookingExtraCreateSchema,
  bookingExtraDemandSchema,
  bookingExtraWithdrawSchema,
  DEFAULT_SAC,
  ERROR_MESSAGES,
  extraShareText,
} from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { createSalesInvoice } from '../bills/sales.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookingExtras, bookings, units } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { linkChoiceExtra } from './choices.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';
import { logActivity } from './leads.js';

const idParams = z.object({ id: z.string().uuid() });
const refuse = (code: keyof typeof ERROR_MESSAGES & string, status = 409) => new DomainError(code, status, ERROR_MESSAGES[code] as string);

const extraColumns = {
  id: bookingExtras.id,
  bookingId: bookingExtras.bookingId,
  extraNo: bookingExtras.extraNo,
  description: bookingExtras.description,
  amountPaise: bookingExtras.amountPaise,
  status: bookingExtras.status,
  agreedNote: bookingExtras.agreedNote,
  agreedBy: bookingExtras.agreedBy,
  agreedAt: bookingExtras.agreedAt,
  agreedDocumentId: bookingExtras.agreedDocumentId,
  agreedDocumentTitle: dmsDocuments.title,
  withdrawnReason: bookingExtras.withdrawnReason,
  demandedAt: bookingExtras.demandedAt,
  dueDate: bookingExtras.dueDate,
  invoiceId: bookingExtras.salesInvoiceId,
  invoiceNo: salesInvoices.docNo,
  invoiceStatus: salesInvoices.status,
  invoiceTotalPaise: salesInvoices.totalPaise,
  createdAt: bookingExtras.createdAt,
  updatedAt: bookingExtras.updatedAt,
};

function extrasQuery(db: DbOrTx) {
  return db
    .select(extraColumns)
    .from(bookingExtras)
    .leftJoin(salesInvoices, eq(salesInvoices.id, bookingExtras.salesInvoiceId))
    .leftJoin(dmsDocuments, eq(dmsDocuments.id, bookingExtras.agreedDocumentId));
}

/** Pass 8, 2.1: a booking's extras, by number, and what the client agreed to (before GST). */
export async function bookingExtrasOf(db: DbOrTx, bookingId: string) {
  const extras = await extrasQuery(db).where(eq(bookingExtras.bookingId, bookingId)).orderBy(asc(bookingExtras.extraNo));
  return { extras, extrasAgreedPaise: extras.filter((e) => e.status === 'agreed').reduce((s, e) => s + e.amountPaise, 0) };
}
export type BookingExtraRow = Awaited<ReturnType<typeof bookingExtrasOf>>['extras'][number];

async function extraRow(db: DbOrTx, id: string) {
  const [row] = await extrasQuery(db).where(eq(bookingExtras.id, id));
  if (!row) throw notFound('Extra');
  return row;
}

/** Locks the extra's booking, then the extra, so numbering and demands run one at a time per booking. */
async function lockExtra(tx: Tx, id: string) {
  const [ref] = await tx.select({ bookingId: bookingExtras.bookingId }).from(bookingExtras).where(eq(bookingExtras.id, id));
  if (!ref) throw notFound('Extra');
  const [b] = await tx.select().from(bookings).where(eq(bookings.id, ref.bookingId)).for('update');
  const [e] = await tx.select().from(bookingExtras).where(eq(bookingExtras.id, id)).for('update');
  return { b: b!, e: e! };
}

/** A demand raised and not cancelled. */
async function liveDemand(tx: Tx, invoiceId: string | null): Promise<boolean> {
  if (!invoiceId) return false;
  const [inv] = await tx.select({ status: salesInvoices.status }).from(salesInvoices).where(eq(salesInvoices.id, invoiceId));
  return !!inv && inv.status !== 'cancelled';
}

/**
 * Client extras (Pass 8, 2.1): the office adds an extra to an executed booking and sends it to the
 * client on WhatsApp; an owner or manager records that the client agreed, with the client's reply
 * filed in Documents; only then does Raise demand make a draft GST invoice, the same way a stage
 * demand does. An extra can be withdrawn until it is demanded.
 */
export async function bookingExtraRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('bookings.manage')];
  const approvers = [app.authenticate, requirePermission('bookings.approve')];

  app.post('/api/bookings/:id/extras', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = bookingExtraCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const extraId = await app.db.transaction(async (tx) => {
      const [b] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update');
      if (!b) throw notFound('Booking');
      if (b.stage !== 'booked') throw refuse('BOOKING_NOT_EXECUTED');
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${bookingExtras.extraNo}), 0)::int` }).from(bookingExtras).where(eq(bookingExtras.bookingId, id));
      const [row] = await tx
        .insert(bookingExtras)
        .values({ bookingId: id, extraNo: (last?.n ?? 0) + 1, description: body.description, amountPaise: body.amountPaise, createdBy: actor.id })
        .returning({ id: bookingExtras.id, extraNo: bookingExtras.extraNo });
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'booking_extras', entityId: row!.id, after: { bookingId: id, extraNo: row!.extraNo, ...body } });
      if (body.choiceId) await linkChoiceExtra(tx, id, body.choiceId, row!.id, actor, audit);
      return row!.id;
    });
    return reply.status(201).send(await extraRow(app.db, extraId));
  });

  app.post('/api/booking-extras/:id/agree', { preHandler: approvers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = bookingExtraAgreeSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { b, e } = await lockExtra(tx, id);
      if (e.status === 'withdrawn') throw refuse('EXTRA_WITHDRAWN');
      if (e.status === 'agreed') throw refuse('EXTRA_ALREADY_AGREED');
      // Owner ruling: the client's WhatsApp reply is filed in Documents before the extra counts as agreed.
      {
        const [doc] = !body.documentId ? [] : await tx
          .select({ id: dmsDocuments.id })
          .from(dmsDocuments)
          .where(and(eq(dmsDocuments.id, body.documentId), eq(dmsDocuments.category, 'client'), eq(dmsDocuments.partyId, b.clientPartyId), isNull(dmsDocuments.archivedAt)));
        if (!doc) throw refuse('EXTRA_DOCUMENT', 422);
      }
      const now = new Date();
      await tx
        .update(bookingExtras)
        .set({ status: 'agreed', agreedNote: body.note, agreedBy: actor.id, agreedAt: now, agreedDocumentId: body.documentId!, updatedAt: now })
        .where(eq(bookingExtras.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'agree', entity: 'booking_extras', entityId: id, before: { status: e.status }, after: { status: 'agreed', note: body.note, documentId: body.documentId } });
      if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Client agreed to extra ${e.extraNo} on ${b.bookingNo}: ${e.description}`, actor.id, { type: 'booking', id: b.id });
    });
    return extraRow(app.db, id);
  });

  app.post('/api/booking-extras/:id/withdraw', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = bookingExtraWithdrawSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { e } = await lockExtra(tx, id);
      if (e.status === 'withdrawn') throw refuse('EXTRA_WITHDRAWN');
      if (await liveDemand(tx, e.salesInvoiceId)) throw refuse('EXTRA_ALREADY_DEMANDED');
      await tx
        .update(bookingExtras)
        .set({ status: 'withdrawn', agreedAt: null, salesInvoiceId: null, demandedAt: null, dueDate: null, withdrawnReason: reason, updatedAt: new Date() })
        .where(eq(bookingExtras.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'withdraw', entity: 'booking_extras', entityId: id, before: { status: e.status, agreedAt: e.agreedAt, agreedNote: e.agreedNote }, after: { status: 'withdrawn', reason } });
    });
    return extraRow(app.db, id);
  });

  /** Demand for an agreed extra: a draft GST sales invoice at the booking's rate (the invoice workflow posts it). */
  app.post('/api/booking-extras/:id/demand', { preHandler: [app.authenticate, requirePermission('bills.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = bookingExtraDemandSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      const { b, e } = await lockExtra(tx, id);
      if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
      if (e.status === 'withdrawn') throw refuse('EXTRA_WITHDRAWN');
      if (e.status !== 'agreed') throw refuse('EXTRA_NOT_AGREED');
      if (await liveDemand(tx, e.salesInvoiceId)) throw refuse('EXTRA_ALREADY_DEMANDED');
      if (body.dueDate && body.dueDate < body.invoiceDate) throw new DomainError('BAD_DATE', 422, 'The due date cannot be before the demand date');
      const [project] = await tx.select({ stateCode: projects.stateCode }).from(projects).where(eq(projects.id, b.projectId));
      const [unit] = b.unitId ? await tx.select({ unitNo: units.unitNo }).from(units).where(eq(units.id, b.unitId)) : [];
      const invoice = await createSalesInvoice(
        tx,
        {
          partyId: b.clientPartyId,
          projectId: b.projectId,
          invoiceDate: body.invoiceDate,
          // Construction services are supplied where the property is.
          placeOfSupply: project!.stateCode,
          notes: `Extra ${e.extraNo} under ${b.bookingNo}${unit ? `, unit ${unit.unitNo}` : ''}, agreed by the client${body.dueDate ? `, due ${body.dueDate}` : ''}`,
          lines: [{ description: `Extra ${e.extraNo}: ${e.description}`, sac: DEFAULT_SAC, taxablePaise: e.amountPaise, gstBps: b.gstBps }],
        },
        actor,
        audit,
      );
      await tx.update(bookingExtras).set({ salesInvoiceId: invoice.id, demandedAt: new Date(), dueDate: body.dueDate ?? null, updatedAt: new Date() }).where(eq(bookingExtras.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'demand', entity: 'booking_extras', entityId: id, after: { invoiceId: invoice.id, invoiceDate: body.invoiceDate, dueDate: body.dueDate ?? null } });
      if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Demand raised for extra ${e.extraNo} of ${b.bookingNo}`, actor.id, { type: 'booking', id: b.id });
      return { invoiceId: invoice.id };
    });
    return reply.status(201).send(out);
  });

  /** The WhatsApp text asking the client to confirm, and the client's phone (none: WhatsApp asks). */
  app.get('/api/booking-extras/:id/share-text', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await app.db
      .select({ description: bookingExtras.description, amountPaise: bookingExtras.amountPaise, clientName: parties.name, phone: parties.phone })
      .from(bookingExtras)
      .innerJoin(bookings, eq(bookings.id, bookingExtras.bookingId))
      .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
      .where(eq(bookingExtras.id, id));
    if (!row) throw notFound('Extra');
    return { text: extraShareText(row), phone: row.phone };
  });
}
