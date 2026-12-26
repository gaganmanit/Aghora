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
  extraLinesShareText,
  extraShareText,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { createSalesInvoice } from '../bills/sales.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookingExtraLines, bookingExtras, bookings, units } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { agreeExtraLines, assertExtraWithdrawable, extraCostPaise, extraLinesOf, hasExtraLines, prepareExtraLines } from '../works/extraLines.js';
import { isWorksBooking } from '../works/jobLines.js';
import { signedNoDemand, worksAccountSigned } from '../works/signedAccount.js';
import { seesCost } from './tiers.js';
import { linkChoiceExtra } from './choices.js';
import { bookingDocument } from './credits.js';
import { actorAndAudit, notFound, officeOnly, type AuditInfo } from './common.js';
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
  planChange: bookingExtras.planChange,
  consentDocumentId: bookingExtras.consentDocumentId,
  architectNoteDocumentId: bookingExtras.architectNoteDocumentId,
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

/**
 * Pass 8, 2.1: a booking's extras, by number, and what the client agreed to (before GST). Pass 12,
 * 3.1: each with its lines by quantity (none for a lump sum); our cost only when `withCost`.
 */
export async function bookingExtrasOf(db: DbOrTx, bookingId: string, withCost = false) {
  const rows = await extrasQuery(db).where(eq(bookingExtras.bookingId, bookingId)).orderBy(asc(bookingExtras.extraNo));
  const lines = await extraLinesOf(db, rows.map((e) => e.id), withCost);
  const extras = rows.map((e) => ({ ...e, lines: lines.get(e.id) ?? [] }));
  return { extras, extrasAgreedPaise: extras.filter((e) => e.status === 'agreed').reduce((s, e) => s + e.amountPaise, 0) };
}
export type BookingExtraRow = Awaited<ReturnType<typeof bookingExtrasOf>>['extras'][number];

async function extraRow(db: DbOrTx, id: string) {
  const [row] = await extrasQuery(db).where(eq(bookingExtras.id, id));
  if (!row) throw notFound('Extra');
  return { ...row, lines: (await extraLinesOf(db, [id], false)).get(id) ?? [] };
}

/**
 * Locks the extra's booking, then its works final account (as signing takes them, re-review N-1),
 * then the extra, so numbering, demands and signing run one at a time per booking. `signed`: the
 * booking's works final account is signed.
 */
async function lockExtra(tx: Tx, id: string) {
  const [ref] = await tx.select({ bookingId: bookingExtras.bookingId }).from(bookingExtras).where(eq(bookingExtras.id, id));
  if (!ref) throw notFound('Extra');
  const [b] = await tx.select().from(bookings).where(eq(bookings.id, ref.bookingId)).for('update');
  const signed = await worksAccountSigned(tx, ref.bookingId);
  const [e] = await tx.select().from(bookingExtras).where(eq(bookingExtras.id, id)).for('update');
  return { b: b!, e: e!, signed };
}

/** A demand raised and not cancelled. */
async function liveDemand(tx: Tx, invoiceId: string | null): Promise<boolean> {
  if (!invoiceId) return false;
  const [inv] = await tx.select({ status: salesInvoices.status }).from(salesInvoices).where(eq(salesInvoices.id, invoiceId));
  return !!inv && inv.status !== 'cancelled';
}

/**
 * Raises the demand for an agreed extra: a draft GST sales invoice of its amount at the booking's
 * rate, place of supply the project's state (the invoice workflow numbers, approves and posts it).
 * The caller holds the booking and the extra locked and has checked the extra may be demanded.
 */
export async function raiseExtraDemand(
  tx: Tx,
  b: { id: string; bookingNo: string; clientPartyId: string; projectId: string; unitId: string | null; leadId: string | null; gstBps: number },
  e: { id: string; extraNo: number; description: string; amountPaise: number },
  input: { invoiceDate: string; dueDate: string | null; note?: string },
  actor: Actor,
  audit: AuditInfo = {},
) {
  const [project] = await tx.select({ stateCode: projects.stateCode, gstScheme: projects.gstScheme }).from(projects).where(eq(projects.id, b.projectId));
  const [unit] = b.unitId ? await tx.select({ unitNo: units.unitNo }).from(units).where(eq(units.id, b.unitId)) : [];
  // Pass 13, 2.7: on a land-sale project the plot is sold without GST, but a development charge
  // (an agreed extra) is a taxable service, billed on a tax invoice at its own rate. CA to confirm.
  const gstBps = project!.gstScheme === 'land_sale' ? await getSetting<number>(tx, 'sales.land_extra_gst_bps') : b.gstBps;
  const invoice = await createSalesInvoice(
    tx,
    {
      partyId: b.clientPartyId,
      projectId: b.projectId,
      invoiceDate: input.invoiceDate,
      // Construction services are supplied where the property is.
      placeOfSupply: project!.stateCode,
      notes: `Extra ${e.extraNo} under ${b.bookingNo}${unit ? `, unit ${unit.unitNo}` : ''}, agreed by the client${input.dueDate ? `, due ${input.dueDate}` : ''}${input.note ? `, ${input.note}` : ''}`,
      lines: [{ description: `Extra ${e.extraNo}: ${e.description}`, sac: DEFAULT_SAC, taxablePaise: e.amountPaise, gstBps }],
    },
    actor,
    audit,
  );
  await tx.update(bookingExtras).set({ salesInvoiceId: invoice.id, demandedAt: new Date(), dueDate: input.dueDate, updatedAt: new Date() }).where(eq(bookingExtras.id, e.id));
  await writeAudit(tx, { actor, ...audit, action: 'demand', entity: 'booking_extras', entityId: e.id, after: { invoiceId: invoice.id, invoiceDate: input.invoiceDate, dueDate: input.dueDate, ...(input.note ? { note: input.note } : {}) } });
  if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Demand raised for extra ${e.extraNo} of ${b.bookingNo}`, actor.id, { type: 'booking', id: b.id });
  return invoice;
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
      // Pass 12, 3.1: an extra by quantity takes its amount from its lines.
      if (body.lines && body.amountPaise !== undefined) throw refuse('EXTRA_AMOUNT_FROM_LINES', 422);
      if (body.lines && !(await isWorksBooking(tx, id))) throw refuse('EXTRA_LINES_ONLY_WORKS', 422);
      const prepared = body.lines ? await prepareExtraLines(tx, id, body.lines) : null;
      const amountPaise = prepared ? prepared.amountPaise : body.amountPaise!;
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${bookingExtras.extraNo}), 0)::int` }).from(bookingExtras).where(eq(bookingExtras.bookingId, id));
      const [row] = await tx
        .insert(bookingExtras)
        .values({ bookingId: id, extraNo: (last?.n ?? 0) + 1, description: body.description, amountPaise, createdBy: actor.id })
        .returning({ id: bookingExtras.id, extraNo: bookingExtras.extraNo });
      if (prepared) await tx.insert(bookingExtraLines).values(prepared.rows.map((r) => ({ ...r, extraId: row!.id })));
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'booking_extras', entityId: row!.id, after: { bookingId: id, extraNo: row!.extraNo, ...body, amountPaise, lines: prepared?.rows } });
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
      const { b, e, signed } = await lockExtra(tx, id);
      if (e.status === 'withdrawn') throw refuse('EXTRA_WITHDRAWN');
      if (e.status === 'agreed') throw refuse('EXTRA_ALREADY_AGREED');
      // Re-review N-1: an extra by quantity adds lines to the job, and a signed final account fixes them.
      if (signed && (await hasExtraLines(tx, id))) throw new DomainError('WORKS_FINAL_ACCOUNT_SIGNED', 409, ERROR_MESSAGES.WORKS_SIGNED_NO_LINES);
      // Owner ruling: the client's WhatsApp reply is filed in Documents before the extra counts as agreed.
      {
        const [doc] = !body.documentId ? [] : await tx
          .select({ id: dmsDocuments.id })
          .from(dmsDocuments)
          .where(and(eq(dmsDocuments.id, body.documentId), eq(dmsDocuments.category, 'client'), eq(dmsDocuments.partyId, b.clientPartyId), isNull(dmsDocuments.archivedAt)));
        if (!doc) throw refuse('EXTRA_DOCUMENT', 422);
      }
      // Pass 12, 3.2: on a project with a RERA number, say whether the extra changes the sanctioned
      // plan; a change needs the allottee's signed consent and the architect's or engineer's note.
      const [project] = await tx.select({ reraNo: projects.reraNo }).from(projects).where(eq(projects.id, b.projectId));
      const registered = !!project?.reraNo;
      if (registered && (body.planChange === undefined || body.planChange === null)) throw refuse('EXTRA_PLAN_CHANGE_ANSWER', 422);
      const planChange = registered ? body.planChange! : null;
      if (planChange && !((await bookingDocument(tx, body.consentDocumentId, b)) && (await bookingDocument(tx, body.architectNoteDocumentId, b)))) {
        throw refuse('EXTRA_PLAN_CHANGE_PAPERS', 422);
      }
      const papers = planChange ? { consentDocumentId: body.consentDocumentId!, architectNoteDocumentId: body.architectNoteDocumentId! } : {};
      const now = new Date();
      await tx
        .update(bookingExtras)
        .set({ status: 'agreed', agreedNote: body.note, agreedBy: actor.id, agreedAt: now, agreedDocumentId: body.documentId!, planChange, ...papers, updatedAt: now })
        .where(eq(bookingExtras.id, id));
      // Pass 12, 3.1: the extra's lines join the job's lines; its reductions lower theirs.
      const jobLineIds = await agreeExtraLines(tx, b.id, id);
      await writeAudit(tx, { actor, ...audit, action: 'agree', entity: 'booking_extras', entityId: id, before: { status: e.status }, after: { status: 'agreed', note: body.note, documentId: body.documentId, planChange, ...papers, ...(jobLineIds.length ? { jobLineIds } : {}) } });
      if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Client agreed to extra ${e.extraNo} on ${b.bookingNo}: ${e.description}`, actor.id, { type: 'booking', id: b.id });
    });
    return extraRow(app.db, id);
  });

  app.post('/api/booking-extras/:id/withdraw', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = bookingExtraWithdrawSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { e, signed } = await lockExtra(tx, id);
      if (e.status === 'withdrawn') throw refuse('EXTRA_WITHDRAWN');
      if (await liveDemand(tx, e.salesInvoiceId)) throw refuse('EXTRA_ALREADY_DEMANDED');
      // Re-review N-1: an agreed extra by quantity's lines (and reductions) are in the signed final account.
      if (signed && e.status === 'agreed' && (await hasExtraLines(tx, id))) throw new DomainError('WORKS_FINAL_ACCOUNT_SIGNED', 409, ERROR_MESSAGES.WORKS_SIGNED_LINES_FIXED);
      if (e.status === 'agreed') await assertExtraWithdrawable(tx, id);
      await tx
        .update(bookingExtras)
        .set({ status: 'withdrawn', agreedAt: null, salesInvoiceId: null, demandedAt: null, dueDate: null, withdrawnReason: reason, updatedAt: new Date() })
        .where(eq(bookingExtras.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'withdraw', entity: 'booking_extras', entityId: id, before: { status: e.status, agreedAt: e.agreedAt, agreedNote: e.agreedNote }, after: { status: 'withdrawn', reason } });
    });
    return extraRow(app.db, id);
  });

  /**
   * Demand for an agreed extra: a draft GST sales invoice at the booking's rate (the invoice workflow
   * posts it). An extra by quantity is refused once the works final account is signed (re-review N-1).
   */
  app.post('/api/booking-extras/:id/demand', { preHandler: [app.authenticate, requirePermission('bills.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = bookingExtraDemandSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      const { b, e, signed } = await lockExtra(tx, id);
      if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
      if (e.status === 'withdrawn') throw refuse('EXTRA_WITHDRAWN');
      if (e.status !== 'agreed') throw refuse('EXTRA_NOT_AGREED');
      if (await liveDemand(tx, e.salesInvoiceId)) throw refuse('EXTRA_ALREADY_DEMANDED');
      // Re-review N-1: a signed works final account bills an extra by quantity with the job's lines.
      // A lump sum is never on the final bill (signing demands it on its own invoice), so its own
      // demand stays the one invoice for it: the correction WORKS_FINAL_ACCOUNT_IN_USE names.
      if (signed && (await hasExtraLines(tx, id))) throw signedNoDemand();
      // Pass 12, 3.1: by measurement, an extra's lines are measured and billed on a running bill.
      if (b.billingMode === 'measurement' && (await hasExtraLines(tx, id))) throw refuse('EXTRA_BILLED_BY_MEASUREMENT');
      if (body.dueDate && body.dueDate < body.invoiceDate) throw new DomainError('BAD_DATE', 422, 'The due date cannot be before the demand date');
      const invoice = await raiseExtraDemand(tx, b, e, { invoiceDate: body.invoiceDate, dueDate: body.dueDate ?? null }, actor, audit);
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
    // Pass 12, 3.1: an extra by quantity shows each line's unit, quantity and rate.
    const lines = (await extraLinesOf(app.db, [id], false)).get(id) ?? [];
    return { text: lines.length ? extraLinesShareText({ ...row, lines }) : extraShareText(row), phone: row.phone };
  });

  /** Pass 12, 3.1: the booking's extras with their lines; our cost and margin for the owner and the manager only. */
  app.get('/api/bookings/:id/extras', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const withCost = seesCost(req.user.role);
    const { extras, extrasAgreedPaise } = await bookingExtrasOf(app.db, id, withCost);
    // 3.2: agreeing an extra on a project with a RERA number asks whether it changes the sanctioned plan.
    const [p] = await app.db.select({ reraNo: projects.reraNo }).from(bookings).innerJoin(projects, eq(projects.id, bookings.projectId)).where(eq(bookings.id, id));
    if (!p) throw notFound('Booking');
    return {
      asksPlanChange: !!p.reraNo,
      extrasAgreedPaise,
      extras: extras.map((e) => {
        if (!withCost || e.lines.length === 0) return e;
        const costPaise = extraCostPaise(e.lines);
        return { ...e, costPaise, marginPaise: costPaise == null ? null : e.amountPaise - costPaise };
      }),
    };
  });
}
