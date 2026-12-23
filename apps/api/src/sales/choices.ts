import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  bookingChoiceChooseSchema,
  bookingChoiceUpdateSchema,
  bookingChoiceWithdrawSchema,
  CHOICE_DUE_DAYS,
  CHOICE_SPEC_KEYS,
  choiceUpgradePaise,
  ERROR_MESSAGES,
  SPEC_LABEL,
  specAllowance,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { bookingChoices, bookingExtras, bookings, quotationTiers, quoteTiers, type SpecRow } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, addDays, areaOut, notFound, officeOnly, type AuditInfo } from './common.js';
import { logActivity } from './leads.js';

/**
 * Pass 9, 2.5 (research B3): the client's choices of tiles, fittings and paint. The office starts
 * them from the booked tier's specification lines, sets the date the site needs each and the
 * allowance, and records the client's choice only with the reply filed in Documents (owner
 * ruling 5). A choice over its allowance is billed as a Pass 8 client extra, linked here.
 */

const idParams = z.object({ id: z.string().uuid() });
const refuse = (code: keyof typeof ERROR_MESSAGES & string, status = 409) => new DomainError(code, status, ERROR_MESSAGES[code] as string);

async function choiceRows(db: DbOrTx, where: ReturnType<typeof eq>) {
  const rows = await db
    .select({
      id: bookingChoices.id,
      bookingId: bookingChoices.bookingId,
      lineNo: bookingChoices.lineNo,
      name: bookingChoices.name,
      spec: bookingChoices.spec,
      neededBy: bookingChoices.neededBy,
      allowanceRatePaise: bookingChoices.allowanceRatePaise,
      allowanceUnit: bookingChoices.allowanceUnit,
      qty: bookingChoices.qty,
      status: bookingChoices.status,
      choice: bookingChoices.choice,
      chosenRatePaise: bookingChoices.chosenRatePaise,
      replyDocumentId: bookingChoices.replyDocumentId,
      replyDocumentTitle: dmsDocuments.title,
      extraId: bookingChoices.extraId,
      extraNo: bookingExtras.extraNo,
      extraStatus: bookingExtras.status,
      chosenAt: bookingChoices.chosenAt,
    })
    .from(bookingChoices)
    .leftJoin(dmsDocuments, eq(dmsDocuments.id, bookingChoices.replyDocumentId))
    .leftJoin(bookingExtras, eq(bookingExtras.id, bookingChoices.extraId))
    .where(where)
    .orderBy(asc(bookingChoices.lineNo));
  return rows.map((r) => {
    const qty = areaOut(r.qty);
    return { ...r, qty, upgradePaise: r.status === 'chosen' ? choiceUpgradePaise(r.allowanceRatePaise, r.chosenRatePaise, qty) : null };
  });
}
export type BookingChoiceRow = Awaited<ReturnType<typeof choiceRows>>[number];

/** A booking's client choices, by line. */
export const bookingChoicesOf = (db: DbOrTx, bookingId: string) => choiceRows(db, eq(bookingChoices.bookingId, bookingId));

async function choiceRow(db: DbOrTx, id: string) {
  const [row] = await choiceRows(db, eq(bookingChoices.id, id));
  if (!row) throw notFound('Choice');
  return row;
}

/** Locks the choice's booking, then the choice, as extras do. */
async function lockChoice(tx: Tx, id: string) {
  const [ref] = await tx.select({ bookingId: bookingChoices.bookingId }).from(bookingChoices).where(eq(bookingChoices.id, id));
  if (!ref) throw notFound('Choice');
  const [b] = await tx.select().from(bookings).where(eq(bookings.id, ref.bookingId)).for('update');
  const [c] = await tx.select().from(bookingChoices).where(eq(bookingChoices.id, id)).for('update');
  return { b: b!, c: c! };
}

/**
 * The specification lines a booking's choices start from: the accepted quotation's tier as quoted
 * (a snapshot), else the rate card's tier, else none (a unit sale has no tier). Matched by label.
 */
async function tierSpecs(tx: Tx, b: typeof bookings.$inferSelect): Promise<SpecRow[]> {
  if (!b.tier) return [];
  if (b.quotationId) {
    const [q] = await tx.select({ specs: quotationTiers.specs }).from(quotationTiers).where(and(eq(quotationTiers.quotationId, b.quotationId), eq(quotationTiers.tier, b.tier)));
    if (q) return q.specs;
  }
  const [t] = await tx.select({ specs: quoteTiers.specs }).from(quoteTiers).where(eq(quoteTiers.tier, b.tier));
  return t?.specs ?? [];
}

/**
 * Pass 9, 2.5: links a new extra to the chosen choice whose upgrade it bills (called inside the
 * extra's transaction). The choice must be on the same booking, chosen, and without a live extra.
 */
export async function linkChoiceExtra(tx: Tx, bookingId: string, choiceId: string, extraId: string, actor: Actor, audit: AuditInfo): Promise<void> {
  const [c] = await tx.select().from(bookingChoices).where(and(eq(bookingChoices.id, choiceId), eq(bookingChoices.bookingId, bookingId))).for('update');
  if (!c) throw notFound('Choice');
  if (c.status !== 'chosen') throw refuse('CHOICE_NOT_CHOSEN');
  if (c.extraId) {
    const [e] = await tx.select({ status: bookingExtras.status }).from(bookingExtras).where(eq(bookingExtras.id, c.extraId));
    if (e && e.status !== 'withdrawn') throw refuse('CHOICE_EXTRA_LINKED');
  }
  await tx.update(bookingChoices).set({ extraId }).where(eq(bookingChoices.id, choiceId));
  await writeAudit(tx, { actor, ...audit, action: 'link_extra', entity: 'booking_choices', entityId: choiceId, before: { extraId: c.extraId }, after: { extraId } });
}

/**
 * "Client choice needed": an open choice of a live booking, from 5 days before its Needed by
 * (start of that day, IST); the rule's first level is at once. It names no money, so it carries
 * the booking's project and the site supervisor sees it. Choosing or withdrawing resolves it.
 */
registerEscalationSource('choice_due', {
  label: 'Client choice needed',
  async list(db) {
    const rows = await db
      .select({ id: bookingChoices.id, name: bookingChoices.name, neededBy: bookingChoices.neededBy, bookingId: bookings.id, projectId: bookings.projectId })
      .from(bookingChoices)
      .innerJoin(bookings, eq(bookings.id, bookingChoices.bookingId))
      .where(and(eq(bookingChoices.status, 'open'), isNotNull(bookingChoices.neededBy), ne(bookings.stage, 'cancelled')));
    return rows.map((r) => ({
      entityType: 'booking_choice',
      entityId: r.id,
      title: `Client choice needed by ${dateText(r.neededBy)}: ${r.name}`,
      link: `/bookings/${r.bookingId}`,
      projectId: r.projectId,
      since: new Date(Date.parse(`${addDays(r.neededBy!, -CHOICE_DUE_DAYS)}T00:00:00+05:30`)),
    }));
  },
});

export async function bookingChoiceRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('crm.manage')];

  app.get('/api/bookings/:id/choices', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [b] = await app.db.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, id));
    if (!b) throw notFound('Booking');
    return bookingChoicesOf(app.db, id);
  });

  /** One open choice per chosen specification line of the booked tier; once per booking. */
  app.post('/api/bookings/:id/choices/start', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [b] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update');
      if (!b) throw notFound('Booking');
      if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
      const [any] = await tx.select({ id: bookingChoices.id }).from(bookingChoices).where(eq(bookingChoices.bookingId, id)).limit(1);
      if (any) throw refuse('CHOICES_STARTED');
      const specs = await tierSpecs(tx, b);
      const lines = CHOICE_SPEC_KEYS.map((k, i) => {
        const spec = specs.find((s) => s.label.trim().toLowerCase() === SPEC_LABEL[k].toLowerCase())?.value?.trim() || null;
        const allowance = specAllowance(spec);
        return { bookingId: id, lineNo: i + 1, name: SPEC_LABEL[k], spec, allowanceRatePaise: allowance?.ratePaise ?? null, allowanceUnit: allowance?.unit ?? null, createdBy: actor.id };
      });
      await tx.insert(bookingChoices).values(lines);
      await writeAudit(tx, { actor, ...audit, action: 'start_choices', entity: 'bookings', entityId: id, after: { lines: lines.map((l) => l.name) } });
    });
    return reply.status(201).send(await bookingChoicesOf(app.db, id));
  });

  app.put('/api/booking-choices/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = bookingChoiceUpdateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { c } = await lockChoice(tx, id);
      if (c.status !== 'open') throw refuse('CHOICE_NOT_OPEN');
      const after = {
        name: body.name,
        neededBy: body.neededBy,
        allowanceRatePaise: body.allowanceRatePaise ?? null,
        allowanceUnit: body.allowanceUnit ?? null,
        qty: body.qty ?? null,
      };
      await tx.update(bookingChoices).set(after).where(eq(bookingChoices.id, id));
      const before = { name: c.name, neededBy: c.neededBy, allowanceRatePaise: c.allowanceRatePaise, allowanceUnit: c.allowanceUnit, qty: c.qty };
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'booking_choices', entityId: id, before, after });
    });
    return choiceRow(app.db, id);
  });

  /** The client's choice, with the reply filed in the client's or the project's documents. */
  app.post('/api/booking-choices/:id/choose', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = bookingChoiceChooseSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { b, c } = await lockChoice(tx, id);
      if (c.status !== 'open') throw refuse('CHOICE_NOT_OPEN');
      const [doc] = await tx
        .select({ id: dmsDocuments.id })
        .from(dmsDocuments)
        .where(and(
          eq(dmsDocuments.id, body.replyDocumentId),
          isNull(dmsDocuments.archivedAt),
          or(and(eq(dmsDocuments.category, 'client'), eq(dmsDocuments.partyId, b.clientPartyId)), eq(dmsDocuments.projectId, b.projectId)),
        ));
      if (!doc) throw refuse('CHOICE_NEEDS_REPLY', 422);
      const now = new Date();
      await tx
        .update(bookingChoices)
        .set({ status: 'chosen', choice: body.choice, chosenRatePaise: body.chosenRatePaise ?? null, replyDocumentId: doc.id, chosenAt: now, chosenBy: actor.id })
        .where(eq(bookingChoices.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'choose', entity: 'booking_choices', entityId: id, before: { status: c.status }, after: { status: 'chosen', ...body } });
      if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Client chose ${c.name.toLowerCase()} on ${b.bookingNo}: ${body.choice}`, actor.id, { type: 'booking', id: b.id });
    });
    return choiceRow(app.db, id);
  });

  app.post('/api/booking-choices/:id/withdraw', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = bookingChoiceWithdrawSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { c } = await lockChoice(tx, id);
      if (c.status !== 'open') throw refuse('CHOICE_NOT_OPEN');
      await tx.update(bookingChoices).set({ status: 'withdrawn' }).where(eq(bookingChoices.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'withdraw', entity: 'booking_choices', entityId: id, before: { status: c.status }, after: { status: 'withdrawn', reason } });
    });
    return choiceRow(app.db, id);
  });
}

