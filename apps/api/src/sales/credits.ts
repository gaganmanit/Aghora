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
  gstOn,
} from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesCreditNotes, salesInvoices } from '../db/schema/bills.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { parties } from '../db/schema/masters.js';
import { bookingCredits, bookings, bookingStages, worksFinalAccounts } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { lockedWorksAccount, signatureCounts } from '../works/signedAccount.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';
import { creditableOn, createSalesCreditNote } from './creditNotes.js';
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

/** The invoices a booking raised: its stage and extra demands, and (Pass 12, 2.2) its running and final bills. */
export const bookingInvoiceIds = (bookingId: string) => sql`(
  select s.sales_invoice_id from booking_stages s where s.booking_id = ${bookingId} and s.sales_invoice_id is not null
  union all select e.sales_invoice_id from booking_extras e where e.booking_id = ${bookingId} and e.sales_invoice_id is not null
  union all select wb.sales_invoice_id from works_bills wb where wb.booking_id = ${bookingId})`;

/**
 * Pass 10, 2.2: a booking's credits by number, and what they come to: agreed (before GST), waiting
 * (agreed and not yet taken off a demand or given by a credit note), and credited (posted credit
 * notes on the booking's invoices, with GST).
 */
export async function bookingCreditsOf(db: DbOrTx, bookingId: string) {
  const rows = await creditsQuery(db).where(eq(bookingCredits.bookingId, bookingId)).orderBy(asc(bookingCredits.creditNo));
  // Review M-5: a credit waiting after the last stage is demanded (its credit note was cancelled) can have its note made again.
  // Re-review N-1: not once a works final account is signed, which took it off already. Pass 13 T-2:
  // a credit agreed after signing was not taken off by it, so its note can be made again at once.
  const [fa] = await db.select({ status: worksFinalAccounts.status, signedCreditIds: worksFinalAccounts.signedCreditIds }).from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, bookingId));
  const signed = fa?.status === 'signed';
  const lastDemanded = !signed && !!(await lastStage(db, bookingId))?.demanded;
  const credits = rows.map((c) => {
    const state = creditState(c);
    const countedBySignedAccount = c.status === 'agreed' && signatureCounts(fa, c.id);
    return { ...c, state, countedBySignedAccount, noteAgain: state === 'waiting' && (signed ? !countedBySignedAccount : lastDemanded) };
  });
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

/**
 * Review M-4: the posted invoice a credit note for `amountPaise` (before GST) is drafted against: the
 * latest stage demand with enough left on it (its total less live credit notes), else the latest
 * extras invoice with enough left. When none has enough, 422 CREDIT_NOTE_MORE_THAN_INVOICE names the
 * most any one has left.
 */
async function invoiceForCredit(tx: Tx, bookingId: string, amountPaise: number, gstBps: number): Promise<string> {
  const stageIds = sql`(select s.sales_invoice_id from booking_stages s where s.booking_id = ${bookingId} and s.sales_invoice_id is not null)`;
  const invoices = await tx
    .select({ id: salesInvoices.id, interState: salesInvoices.interState, stage: sql<boolean>`${salesInvoices.id} in ${stageIds}` })
    .from(salesInvoices)
    .where(and(eq(salesInvoices.status, 'posted'), sql`${salesInvoices.id} in ${bookingInvoiceIds(bookingId)}`))
    .orderBy(desc(salesInvoices.invoiceDate), desc(salesInvoices.createdAt));
  if (invoices.length === 0) throw refuse('CREDIT_NO_POSTED_INVOICE');
  let most = 0;
  for (const inv of [...invoices.filter((i) => i.stage), ...invoices.filter((i) => !i.stage)]) {
    const left = await creditableOn(tx, inv.id);
    if (amountPaise + gstOn(amountPaise, gstBps, inv.interState).gstPaise <= left) return inv.id;
    most = Math.max(most, left);
  }
  throw refuse('CREDIT_NOTE_MORE_THAN_INVOICE', 422, ERROR_MESSAGES.CREDIT_NOTE_MORE_THAN_INVOICE(formatINR(most)));
}

/** Drafts the credit note of an agreed credit (after the last demand), dated today. */
async function draftCreditNote(tx: Tx, b: { id: string; bookingNo: string; gstBps: number }, c: { creditNo: number; description: string; amountPaise: number }, actor: Parameters<typeof createSalesCreditNote>[2], audit: Parameters<typeof createSalesCreditNote>[3]) {
  return createSalesCreditNote(
    tx,
    {
      invoiceId: await invoiceForCredit(tx, b.id, c.amountPaise, b.gstBps),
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

async function creditRow(db: DbOrTx, id: string) {
  const [row] = await creditsQuery(db).where(eq(bookingCredits.id, id));
  if (!row) throw notFound('Credit');
  return { ...row, state: creditState(row) };
}

/**
 * Locks the credit's booking, then its works final account (as signing takes them), then the credit.
 * `signed`: the booking's works final account is signed (re-review N-1). `counted`: and its signature
 * counted this credit, so took it off already (Pass 13 T-2: not so for a credit agreed after signing).
 */
async function lockCredit(tx: Tx, id: string) {
  const [ref] = await tx.select({ bookingId: bookingCredits.bookingId }).from(bookingCredits).where(eq(bookingCredits.id, id));
  if (!ref) throw notFound('Credit');
  const [b] = await tx.select().from(bookings).where(eq(bookings.id, ref.bookingId)).for('update');
  const fa = await lockedWorksAccount(tx, ref.bookingId);
  const [c] = await tx.select().from(bookingCredits).where(eq(bookingCredits.id, id)).for('update');
  return { b: b!, c: c!, signed: fa?.status === 'signed', counted: c!.status === 'agreed' && signatureCounts(fa, id) };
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
      // Review M-12: a second tap (or a second entry) of the same credit while the first is still proposed.
      const [same] = await tx
        .select({ creditNo: bookingCredits.creditNo })
        .from(bookingCredits)
        .where(and(eq(bookingCredits.bookingId, id), eq(bookingCredits.status, 'proposed'), eq(bookingCredits.amountPaise, body.amountPaise), sql`lower(trim(${bookingCredits.description})) = lower(trim(${body.description}))`));
      if (same) throw refuse('CREDIT_SAME_OPEN', 409, ERROR_MESSAGES.CREDIT_SAME_OPEN(same.creditNo));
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
      const { b, c, signed } = await lockCredit(tx, id);
      if (c.status === 'withdrawn') throw refuse('CREDIT_WITHDRAWN');
      if (c.status !== 'proposed') throw refuse('CREDIT_NOT_PROPOSED');
      if (b.stage !== 'booked') throw refuse('BOOKING_NOT_EXECUTED');
      // Owner ruling 5: the client's signed change is filed in Documents before the credit counts.
      if (!(await bookingDocument(tx, body.agreedDocumentId, b))) throw refuse('CREDIT_NEEDS_SIGNED_CHANGE', 422);
      const last = await lastStage(tx, b.id);
      let creditNoteId: string | null = null;
      // Re-review N-1: once a works final account is signed no stage is demanded, so a credit agreed
      // then does not wait for the last demand: its credit note is drafted now, as after that demand.
      if (last && !last.demanded && !signed) {
        // The credit waits for the last demand, which is raised less it; that demand must stay above zero.
        const waiting = await creditsForLastDemand(tx, b.id, last.id);
        const total = waiting.reduce((s, x) => s + x.amountPaise, 0) + c.amountPaise;
        if (total >= last.amountPaise) throw refuse('CREDIT_MORE_THAN_LAST_STAGE', 422, ERROR_MESSAGES.CREDIT_MORE_THAN_LAST_STAGE(formatINR(last.amountPaise)));
      } else {
        creditNoteId = await draftCreditNote(tx, b, c, actor, audit);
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

  /**
   * Review M-5: an agreed credit whose credit note was cancelled after the last stage was demanded
   * waits with nothing to take it off; this drafts its credit note again for the owner's approval.
   */
  app.post('/api/booking-credits/:id/credit-note', { preHandler: approvers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { b, c, signed, counted } = await lockCredit(tx, id);
      const row = await creditRow(tx, id);
      if (b.stage !== 'booked') throw refuse('BOOKING_NOT_EXECUTED');
      if (row.state !== 'waiting') throw refuse('CREDIT_NOT_WAITING');
      // Re-review N-1: a signed works final account took a waiting credit off its final bill (or its
      // credit notes) already; a note for it now would give it twice. Reopen the account first.
      if (counted) throw new DomainError('WORKS_FINAL_ACCOUNT_SIGNED', 409, ERROR_MESSAGES.WORKS_SIGNED_NO_CREDIT_NOTE);
      // Pass 13 T-2: a credit agreed after signing is given by its own note, drafted at once on
      // agreeing (no stage is demanded after signing); one discarded is drafted again the same way.
      if (!signed && !(await lastStage(tx, b.id))?.demanded) throw refuse('CREDIT_WAITS_FOR_LAST_DEMAND');
      const creditNoteId = await draftCreditNote(tx, b, c, actor, audit);
      await tx.update(bookingCredits).set({ creditNoteId, stageId: null }).where(eq(bookingCredits.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'credit_note_again', entity: 'booking_credits', entityId: id, before: { creditNoteId: c.creditNoteId, stageId: c.stageId }, after: { creditNoteId } });
    });
    return creditRow(app.db, id);
  });

  app.post('/api/booking-credits/:id/withdraw', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = bookingCreditWithdrawSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { counted } = await lockCredit(tx, id);
      const row = await creditRow(tx, id);
      if (row.status === 'withdrawn') throw refuse('CREDIT_WITHDRAWN');
      if (row.state === 'on_demand' || row.state === 'credit_note') throw refuse('CREDIT_ALREADY_APPLIED');
      // Re-review N-1: a signed works final account counts the credits agreed when it was signed;
      // taking one away would leave it short. Pass 13 T-2: one agreed after signing it does not count.
      if (counted) throw new DomainError('WORKS_FINAL_ACCOUNT_SIGNED', 409, ERROR_MESSAGES.WORKS_SIGNED_CREDIT_FIXED);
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
