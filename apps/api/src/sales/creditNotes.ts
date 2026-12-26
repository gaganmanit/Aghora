import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ACTIONS, CREDIT_NOTE_GST_NOTE, dateSchema, DEFAULT_SAC, DOC_STATUSES, ERROR_MESSAGES, formatINR, gstOn, SALES_CREDIT_NOTE_PREFIX } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, reverseEntry, type Actor, type PostLine } from '../accounting/posting.js';
import { docNotFound, historyOf, registerDocType, transition, withPeople, type DocSummary, type WorkflowDoc } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesCreditNoteLines, salesCreditNotes, salesInvoices } from '../db/schema/bills.js';
import { parties } from '../db/schema/masters.js';
import { bookingCredits, bookings } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, officeOnly, type AuditInfo } from './common.js';

const DOC_TYPE = 'sales_credit_note';

const headerColumns = {
  id: salesCreditNotes.id,
  invoiceId: salesCreditNotes.invoiceId,
  invoiceNo: salesInvoices.docNo,
  invoiceDate: salesInvoices.invoiceDate,
  partyId: salesCreditNotes.partyId,
  partyName: parties.name,
  partyGstin: parties.gstin,
  projectId: salesCreditNotes.projectId,
  noteDate: salesCreditNotes.noteDate,
  reason: salesCreditNotes.reason,
  placeOfSupply: salesCreditNotes.placeOfSupply,
  interState: salesCreditNotes.interState,
  taxablePaise: salesCreditNotes.taxablePaise,
  cgstPaise: salesCreditNotes.cgstPaise,
  sgstPaise: salesCreditNotes.sgstPaise,
  igstPaise: salesCreditNotes.igstPaise,
  totalPaise: salesCreditNotes.totalPaise,
  status: salesCreditNotes.status,
  /** The credit note number once posted (CN/26-27/00001). */
  docNo: salesCreditNotes.docNo,
  journalEntryId: salesCreditNotes.journalEntryId,
  postedAt: salesCreditNotes.postedAt,
  createdBy: salesCreditNotes.createdBy,
  createdAt: salesCreditNotes.createdAt,
  updatedAt: salesCreditNotes.updatedAt,
};

/** A credit note with its lines, the booking credit behind it, and its workflow history; 404 DOC_NOT_FOUND. */
export async function getSalesCreditNote(db: DbOrTx, id: string) {
  const [note] = await db
    .select(headerColumns)
    .from(salesCreditNotes)
    .innerJoin(salesInvoices, eq(salesInvoices.id, salesCreditNotes.invoiceId))
    .innerJoin(parties, eq(parties.id, salesCreditNotes.partyId))
    .where(eq(salesCreditNotes.id, id));
  if (!note) throw docNotFound();
  const lines = await db
    .select({ lineNo: salesCreditNoteLines.lineNo, description: salesCreditNoteLines.description, sac: salesCreditNoteLines.sac, taxablePaise: salesCreditNoteLines.taxablePaise, gstBps: salesCreditNoteLines.gstBps, cgstPaise: salesCreditNoteLines.cgstPaise, sgstPaise: salesCreditNoteLines.sgstPaise, igstPaise: salesCreditNoteLines.igstPaise })
    .from(salesCreditNoteLines)
    .where(eq(salesCreditNoteLines.creditNoteId, id))
    .orderBy(asc(salesCreditNoteLines.lineNo));
  const [credit] = await db
    .select({ id: bookingCredits.id, creditNo: bookingCredits.creditNo, bookingId: bookings.id, bookingNo: bookings.bookingNo })
    .from(bookingCredits)
    .innerJoin(bookings, eq(bookings.id, bookingCredits.bookingId))
    .where(eq(bookingCredits.creditNoteId, id));
  return { ...note, lines, credit: credit ?? null, gstNote: CREDIT_NOTE_GST_NOTE, history: await historyOf(db, DOC_TYPE, id) };
}
export type SalesCreditNoteDetail = Awaited<ReturnType<typeof getSalesCreditNote>>;

/** Credit notes without lines, newest first. */
export async function listSalesCreditNotes(db: DbOrTx, status?: (typeof DOC_STATUSES)[number]) {
  return db
    .select(headerColumns)
    .from(salesCreditNotes)
    .innerJoin(salesInvoices, eq(salesInvoices.id, salesCreditNotes.invoiceId))
    .innerJoin(parties, eq(parties.id, salesCreditNotes.partyId))
    .where(status ? eq(salesCreditNotes.status, status) : undefined)
    .orderBy(desc(salesCreditNotes.noteDate), desc(salesCreditNotes.createdAt));
}

/**
 * What a credit note may still take from an invoice: its total less every live (not cancelled)
 * credit note on it, leaving out `selfId`.
 */
export async function creditableOn(db: DbOrTx, invoiceId: string, selfId?: string): Promise<number> {
  const [inv] = await db.select({ totalPaise: salesInvoices.totalPaise }).from(salesInvoices).where(eq(salesInvoices.id, invoiceId));
  const [taken] = await db
    .select({ paise: sql<number>`coalesce(sum(${salesCreditNotes.totalPaise}), 0)::bigint`.mapWith(Number) })
    .from(salesCreditNotes)
    .where(and(eq(salesCreditNotes.invoiceId, invoiceId), ne(salesCreditNotes.status, 'cancelled'), selfId ? ne(salesCreditNotes.id, selfId) : undefined));
  return (inv?.totalPaise ?? 0) - (taken?.paise ?? 0);
}

const tooMuch = (left: number) => new DomainError('CREDIT_NOTE_MORE_THAN_INVOICE', 422, ERROR_MESSAGES.CREDIT_NOTE_MORE_THAN_INVOICE(formatINR(Math.max(0, left))));

/**
 * Drafts a credit note of one line against a posted invoice, at `gstBps` and the invoice's place of
 * supply, dated `noteDate`. Refused when it would take more than the invoice has left after earlier
 * live credit notes (CREDIT_NOTE_MORE_THAN_INVOICE). It is numbered only when approved.
 */
export async function createSalesCreditNote(
  tx: Tx,
  input: { invoiceId: string; noteDate: string; reason: string; description: string; taxablePaise: number; gstBps: number },
  actor: Actor,
  audit: AuditInfo = {},
): Promise<string> {
  const [inv] = await tx.select().from(salesInvoices).where(eq(salesInvoices.id, input.invoiceId)).for('update');
  if (!inv || inv.status !== 'posted') throw new DomainError('UNKNOWN_REFERENCE', 422, 'The invoice is not approved');
  if (input.noteDate < inv.invoiceDate) throw new DomainError('BAD_DATE', 422, `A credit note cannot be dated before its invoice (${inv.invoiceDate})`);
  const tax = gstOn(input.taxablePaise, input.gstBps, inv.interState);
  const totalPaise = input.taxablePaise + tax.gstPaise;
  const left = await creditableOn(tx, inv.id);
  if (totalPaise > left) throw tooMuch(left);
  const [row] = await tx
    .insert(salesCreditNotes)
    .values({
      invoiceId: inv.id,
      partyId: inv.partyId,
      projectId: inv.projectId,
      noteDate: input.noteDate,
      reason: input.reason,
      placeOfSupply: inv.placeOfSupply,
      interState: inv.interState,
      taxablePaise: input.taxablePaise,
      cgstPaise: tax.cgstPaise,
      sgstPaise: tax.sgstPaise,
      igstPaise: tax.igstPaise,
      totalPaise,
      createdBy: actor.id,
    })
    .returning({ id: salesCreditNotes.id });
  await tx.insert(salesCreditNoteLines).values({
    creditNoteId: row!.id,
    lineNo: 1,
    description: input.description,
    sac: DEFAULT_SAC,
    taxablePaise: input.taxablePaise,
    gstBps: input.gstBps,
    cgstPaise: tax.cgstPaise,
    sgstPaise: tax.sgstPaise,
    igstPaise: tax.igstPaise,
  });
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'sales_credit_notes', entityId: row!.id, after: { ...input, ...tax, totalPaise } });
  return row!.id;
}

/**
 * The invoice's posting turned back for the credited value: Dr 4100 revenue (the project) for the
 * taxable value, Dr 2130/2131 or 2132 for the tax, Cr 1130 the client with the project, so the
 * client's statement for the project finds it.
 */
async function noteJournalLines(db: DbOrTx, n: SalesCreditNoteDetail): Promise<PostLine[]> {
  const id = async (code: string) => (await systemAccount(db, code)).id;
  const out: PostLine[] = [{ accountId: await id('4100'), projectId: n.projectId, debitPaise: n.taxablePaise }];
  for (const [code, amount] of [['2130', n.cgstPaise], ['2131', n.sgstPaise], ['2132', n.igstPaise]] as const) {
    if (amount > 0) out.push({ accountId: await id(code), debitPaise: amount });
  }
  out.push({ accountId: await id('1130'), partyId: n.partyId, projectId: n.projectId, creditPaise: n.totalPaise });
  return out;
}

const docColumns = {
  id: salesCreditNotes.id,
  status: salesCreditNotes.status,
  date: salesCreditNotes.noteDate,
  projectId: salesCreditNotes.projectId,
  createdBy: salesCreditNotes.createdBy,
  journalEntryId: salesCreditNotes.journalEntryId,
};

registerDocType<WorkflowDoc>(DOC_TYPE, {
  table: salesCreditNotes,
  postsToLedger: true,
  async load(db, id) {
    const [row] = await db.select(docColumns).from(salesCreditNotes).where(eq(salesCreditNotes.id, id));
    return row ?? null;
  },
  async loadForUpdate(tx, id) {
    const [row] = await tx.select(docColumns).from(salesCreditNotes).where(eq(salesCreditNotes.id, id)).for('update');
    return row ?? null;
  },
  // The invoice must still have room for the note: another note may have been approved meanwhile.
  async beforeApprove(tx, doc) {
    const n = await getSalesCreditNote(tx, doc.id);
    await tx.select({ id: salesInvoices.id }).from(salesInvoices).where(eq(salesInvoices.id, n.invoiceId)).for('update');
    const [inv] = await tx.select({ status: salesInvoices.status }).from(salesInvoices).where(eq(salesInvoices.id, n.invoiceId));
    if (inv?.status !== 'posted') throw new DomainError('INVOICE_NOT_POSTED', 409, 'The invoice of this credit note is cancelled');
    const left = await creditableOn(tx, n.invoiceId, n.id);
    if (n.totalPaise > left) throw tooMuch(left);
  },
  /** CN series, gapless: the number is taken inside the posting, so a draft has none. */
  async post(tx, doc, actor) {
    const n = await getSalesCreditNote(tx, doc.id);
    await tx.update(salesCreditNotes).set({ postedAt: new Date() }).where(eq(salesCreditNotes.id, doc.id));
    return postEntry(
      tx,
      {
        date: n.noteDate,
        narration: `Credit note to ${n.partyName} on invoice ${n.invoiceNo}: ${n.reason}`,
        sourceType: DOC_TYPE,
        sourceId: n.id,
        prefix: SALES_CREDIT_NOTE_PREFIX,
        lines: await noteJournalLines(tx, n),
      },
      actor,
    );
  },
  async cancel(tx, doc, actor, reason, date) {
    if (!doc.journalEntryId) throw new Error(`Posted credit note ${doc.id} has no journal entry`);
    await reverseEntry(tx, doc.journalEntryId, { date, reason }, actor);
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: salesCreditNotes.id,
        status: salesCreditNotes.status,
        date: salesCreditNotes.noteDate,
        amountPaise: salesCreditNotes.totalPaise,
        narration: sql<string>`'Credit note to ' || ${parties.name}`,
        projectId: salesCreditNotes.projectId,
        createdBy: salesCreditNotes.createdBy,
        createdAt: salesCreditNotes.createdAt,
      })
      .from(salesCreditNotes)
      .innerJoin(parties, eq(parties.id, salesCreditNotes.partyId))
      .where(inArray(salesCreditNotes.status, statuses));
  },
});

const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional(), date: dateSchema.optional() }).strict();
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional() });

/** Sales credit notes (/api/sales-credit-notes): the office reads them and moves them through approval. */
export async function salesCreditNoteRoutes(app: FastifyInstance): Promise<void> {
  const office = officeOnly(app);
  app.get('/api/sales-credit-notes', { preHandler: office }, async (req) => listSalesCreditNotes(app.db, listQuery.parse(req.query).status));
  app.get('/api/sales-credit-notes/:id', { preHandler: office }, async (req) => withPeople(app.db, await getSalesCreditNote(app.db, idParams.parse(req.params).id)));
  app.post('/api/sales-credit-notes/:id/:action', { preHandler: office }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { date: body.date, audit });
      return withPeople(tx, await getSalesCreditNote(tx, id));
    });
  });
}
