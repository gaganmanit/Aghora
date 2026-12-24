import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  bookingCreditAgreeSchema,
  bookingCreditCreateSchema,
  bookingCreditWithdrawSchema,
  CREDIT_NOTE_GST_NOTE,
  creditShareText,
  ERROR_MESSAGES,
  formatINR,
} from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesCreditNotes, salesInvoices } from '../db/schema/bills.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { parties } from '../db/schema/masters.js';
import { bookingCredits, bookings, bookingStages } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';
import { createSalesCreditNote } from './creditNotes.js';
import { logActivity } from './leads.js';

const idParams = z.object({ id: z.string().uuid() });
type Code = keyof typeof ERROR_MESSAGES & string;
const refuse = (code: Code, status = 409, message?: string) => new DomainError(code, status, message ?? (ERROR_MESSAGES[code] as string));

/**
 * A document filed for this booking that can hold the client's signed change: not archived, and in
 * the client's documents or the project's (owner ruling 5, as for extras). Also used by the final
 * account (2.3) for its measurement sheet and signed scan.
 */
export async function bookingDocument(db: DbOrTx, documentId: string | null | undefined, b: { clientPartyId: string; projectId: string }): Promise<boolean> {
  if (!documentId) return false;
  const [doc] = await db
    .select({ id: dmsDocuments.id })
    .from(dmsDocuments)
    .where(
      and(
        eq(dmsDocuments.id, documentId),
        isNull(dmsDocuments.archivedAt),
        or(and(eq(dmsDocuments.category, 'client'), eq(dmsDocuments.partyId, b.clientPartyId)), and(eq(dmsDocuments.category, 'project'), eq(dmsDocuments.projectId, b.projectId))),
      ),
    );
  return !!doc;
}

const creditColumns = {
  id: bookingCredits.id,
  bookingId: bookingCredits.bookingId,
  creditNo: bookingCredits.creditNo,
  description: bookingCredits.description,
  amountPaise: bookingCredits.amountPaise,
  status: bookingCredits.status,
  agreedDocumentId: bookingCredits.agreedDocumentId,
  agreedDocumentTitle: dmsDocuments.title,
  agreedBy: bookingCredits.agreedBy,
  agreedAt: bookingCredits.agreedAt,
  stageId: bookingCredits.stageId,
  stageName: bookingStages.name,
  stageInvoiceStatus: sql<string | null>`(select si.status from sales_invoices si where si.id = ${bookingStages.salesInvoiceId})`,
  creditNoteId: bookingCredits.creditNoteId,
  creditNoteNo: salesCreditNotes.docNo,
  creditNoteStatus: salesCreditNotes.status,
  creditNoteTotalPaise: salesCreditNotes.totalPaise,
  withdrawnReason: bookingCredits.withdrawnReason,
  createdAt: bookingCredits.createdAt,
};

function creditsQuery(db: DbOrTx) {
  return db
    .select(creditColumns)
    .from(bookingCredits)
    .leftJoin(dmsDocuments, eq(dmsDocuments.id, bookingCredits.agreedDocumentId))
    .leftJoin(bookingStages, eq(bookingStages.id, bookingCredits.stageId))
    .leftJoin(salesCreditNotes, eq(salesCreditNotes.id, bookingCredits.creditNoteId));
}
type CreditRow = Awaited<ReturnType<typeof creditsQuery>>[number];

/**
 * How an agreed credit stands: taken off the last stage's live demand, given by a live credit note,
 * or waiting (for the last demand, or again after the demand or note was cancelled).
 */
export function creditState(c: Pick<CreditRow, 'status' | 'stageId' | 'stageInvoiceStatus' | 'creditNoteId' | 'creditNoteStatus'>): 'proposed' | 'withdrawn' | 'on_demand' | 'credit_note' | 'waiting' {
  if (c.status !== 'agreed') return c.status;
  if (c.creditNoteId && c.creditNoteStatus !== 'cancelled') return 'credit_note';
  if (c.stageId && c.stageInvoiceStatus && c.stageInvoiceStatus !== 'cancelled') return 'on_demand';
  return 'waiting';
}

/** The invoices a booking raised: its stage and extra demands. */
const bookingInvoiceIds = (bookingId: string) => sql`(
  select s.sales_invoice_id from booking_stages s where s.booking_id = ${bookingId} and s.sales_invoice_id is not null
  union all select e.sales_invoice_id from booking_extras e where e.booking_id = ${bookingId} and e.sales_invoice_id is not null)`;

/**
 * Pass 10, 2.2: a booking's credits by number, and what they come to: agreed (before GST), waiting
 * (agreed and not yet taken off a demand or given by a credit note), and credited (posted credit
 * notes on the booking's invoices, with GST).
 */
export async function bookingCreditsOf(db: DbOrTx, bookingId: string) {
  const rows = await creditsQuery(db).where(eq(bookingCredits.bookingId, bookingId)).orderBy(asc(bookingCredits.creditNo));
  const credits = rows.map((c) => ({ ...c, state: creditState(c) }));
  const [credited] = await db
    .select({ paise: sql<number>`coalesce(sum(${salesCreditNotes.totalPaise}), 0)::bigint`.mapWith(Number) })
    .from(salesCreditNotes)
    .where(and(eq(salesCreditNotes.status, 'posted'), sql`${salesCreditNotes.invoiceId} in ${bookingInvoiceIds(bookingId)}`));
  const agreed = credits.filter((c) => c.status === 'agreed');
  return {
    credits,
    creditsAgreedPaise: agreed.reduce((s, c) => s + c.amountPaise, 0),
    creditsWaitingPaise: agreed.filter((c) => c.state === 'waiting').reduce((s, c) => s + c.amountPaise, 0),
    creditedPaise: credited?.paise ?? 0,
    gstNote: CREDIT_NOTE_GST_NOTE,
  };
}
export type BookingCreditRow = Awaited<ReturnType<typeof bookingCreditsOf>>['credits'][number];

/** The booking's last stage (the highest line), with whether it has a live demand. */
async function lastStage(tx: DbOrTx, bookingId: string) {
  const [s] = await tx.select().from(bookingStages).where(eq(bookingStages.bookingId, bookingId)).orderBy(desc(bookingStages.lineNo)).limit(1);
  if (!s) return null;
  const [inv] = s.salesInvoiceId ? await tx.select({ status: salesInvoices.status }).from(salesInvoices).where(eq(salesInvoices.id, s.salesInvoiceId)) : [];
  return { ...s, demanded: !!inv && inv.status !== 'cancelled' };
}

/**
 * The agreed credits that the demand of `stageId` takes off, when it is the booking's last stage:
 * those not given by a live credit note and not on another live demand. Empty for any other stage.
 */
export async function creditsForLastDemand(tx: Tx, bookingId: string, stageId: string) {
  const last = await lastStage(tx, bookingId);
  if (!last || last.id !== stageId) return [];
  const rows = await creditsQuery(tx).where(and(eq(bookingCredits.bookingId, bookingId), eq(bookingCredits.status, 'agreed'))).orderBy(asc(bookingCredits.creditNo));
  return rows.filter((c) => creditState(c) === 'waiting');
}

/** Marks credits as taken off the stage's demand. */
export async function applyCreditsToStage(tx: Tx, creditIds: string[], stageId: string): Promise<void> {
  if (creditIds.length) await tx.update(bookingCredits).set({ stageId }).where(inArray(bookingCredits.id, creditIds));
}

async function creditRow(db: DbOrTx, id: string) {
  const [row] = await creditsQuery(db).where(eq(bookingCredits.id, id));
  if (!row) throw notFound('Credit');
  return { ...row, state: creditState(row) };
}

/** Locks the credit's booking, then the credit. */
async function lockCredit(tx: Tx, id: string) {
  const [ref] = await tx.select({ bookingId: bookingCredits.bookingId }).from(bookingCredits).where(eq(bookingCredits.id, id));
  if (!ref) throw notFound('Credit');
  const [b] = await tx.select().from(bookings).where(eq(bookings.id, ref.bookingId)).for('update');
  const [c] = await tx.select().from(bookingCredits).where(eq(bookingCredits.id, id)).for('update');
  return { b: b!, c: c! };
}

/**
 * Agreed credits (Pass 10, 2.2): the office proposes a credit for work left out or downgraded and
 * sends it to the client; an owner or manager marks it agreed with the client's signed change filed
 * in Documents. While the last stage has no live demand the credit waits and that demand is raised
 * less it; once the last stage is demanded, agreeing drafts a sales credit note against the
 * booking's latest posted invoice, which the owner approves like an invoice.
 */
export async function bookingCreditRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('crm.manage')];
  const approvers = [app.authenticate, requirePermission('bookings.approve')];

  app.get('/api/bookings/:id/credits', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [b] = await app.db.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, id));
    if (!b) throw notFound('Booking');
    return bookingCreditsOf(app.db, id);
  });

  app.post('/api/bookings/:id/credits', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = bookingCreditCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const creditId = await app.db.transaction(async (tx) => {
      const [b] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update');
      if (!b) throw notFound('Booking');
      if (b.stage !== 'booked') throw refuse('BOOKING_NOT_EXECUTED');
      const [last] = await tx.select({ n: sql<number>`coalesce(max(${bookingCredits.creditNo}), 0)::int` }).from(bookingCredits).where(eq(bookingCredits.bookingId, id));
      const [row] = await tx
        .insert(bookingCredits)
        .values({ bookingId: id, creditNo: (last?.n ?? 0) + 1, description: body.description, amountPaise: body.amountPaise, createdBy: actor.id })
        .returning({ id: bookingCredits.id, creditNo: bookingCredits.creditNo });
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'booking_credits', entityId: row!.id, after: { bookingId: id, creditNo: row!.creditNo, ...body } });
      return row!.id;
    });
    return reply.status(201).send(await creditRow(app.db, creditId));
  });

  app.post('/api/booking-credits/:id/agree', { preHandler: approvers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = bookingCreditAgreeSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { b, c } = await lockCredit(tx, id);
      if (c.status === 'withdrawn') throw refuse('CREDIT_WITHDRAWN');
      if (c.status !== 'proposed') throw refuse('CREDIT_NOT_PROPOSED');
      if (b.stage !== 'booked') throw refuse('BOOKING_NOT_EXECUTED');
      // Owner ruling 5: the client's signed change is filed in Documents before the credit counts.
      if (!(await bookingDocument(tx, body.agreedDocumentId, b))) throw refuse('CREDIT_NEEDS_SIGNED_CHANGE', 422);
      const last = await lastStage(tx, b.id);
      let creditNoteId: string | null = null;
      if (last && !last.demanded) {
        // The credit waits for the last demand, which is raised less it; that demand must stay above zero.
        const waiting = await creditsForLastDemand(tx, b.id, last.id);
        const total = waiting.reduce((s, x) => s + x.amountPaise, 0) + c.amountPaise;
        if (total >= last.amountPaise) throw refuse('CREDIT_MORE_THAN_LAST_STAGE', 422, ERROR_MESSAGES.CREDIT_MORE_THAN_LAST_STAGE(formatINR(last.amountPaise)));
      } else {
        const [invoice] = await tx
          .select({ id: salesInvoices.id })
          .from(salesInvoices)
          .where(and(eq(salesInvoices.status, 'posted'), sql`${salesInvoices.id} in ${bookingInvoiceIds(b.id)}`))
          .orderBy(desc(salesInvoices.invoiceDate), desc(salesInvoices.createdAt))
          .limit(1);
        if (!invoice) throw refuse('CREDIT_NO_POSTED_INVOICE');
        creditNoteId = await createSalesCreditNote(
          tx,
          {
            invoiceId: invoice.id,
            noteDate: todayIst(),
            reason: `Agreed credit CR-${c.creditNo} under ${b.bookingNo}: ${c.description}`,
            description: `Agreed credit CR-${c.creditNo}: ${c.description}`,
            taxablePaise: c.amountPaise,
            gstBps: b.gstBps,
          },
          actor,
          audit,
        );
      }
      const now = new Date();
      await tx
        .update(bookingCredits)
        .set({ status: 'agreed', agreedBy: actor.id, agreedAt: now, agreedDocumentId: body.agreedDocumentId!, creditNoteId })
        .where(eq(bookingCredits.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'agree', entity: 'booking_credits', entityId: id, before: { status: c.status }, after: { status: 'agreed', documentId: body.agreedDocumentId, creditNoteId } });
      if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Client agreed to credit CR-${c.creditNo} on ${b.bookingNo}: ${c.description}`, actor.id, { type: 'booking', id: b.id });
    });
    return creditRow(app.db, id);
  });

  app.post('/api/booking-credits/:id/withdraw', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = bookingCreditWithdrawSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      await lockCredit(tx, id);
      const row = await creditRow(tx, id);
      if (row.status === 'withdrawn') throw refuse('CREDIT_WITHDRAWN');
      if (row.state === 'on_demand' || row.state === 'credit_note') throw refuse('CREDIT_ALREADY_APPLIED');
      await tx.update(bookingCredits).set({ status: 'withdrawn', stageId: null, withdrawnReason: reason }).where(eq(bookingCredits.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'withdraw', entity: 'booking_credits', entityId: id, before: { status: row.status, stageId: row.stageId }, after: { status: 'withdrawn', reason } });
    });
    return creditRow(app.db, id);
  });

  /** The WhatsApp text asking the client to sign the change, and the client's phone. */
  app.get('/api/booking-credits/:id/share-text', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await app.db
      .select({ creditNo: bookingCredits.creditNo, description: bookingCredits.description, amountPaise: bookingCredits.amountPaise, clientName: parties.name, phone: parties.phone })
      .from(bookingCredits)
      .innerJoin(bookings, eq(bookings.id, bookingCredits.bookingId))
      .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
      .where(eq(bookingCredits.id, id));
    if (!row) throw notFound('Credit');
    return { text: creditShareText(row), phone: row.phone };
  });
}
