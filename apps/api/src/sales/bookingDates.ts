import type { FastifyInstance } from 'fastify';
import { eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { bookingDatesSchema, ERROR_MESSAGES } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { bookings } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { getAgreement } from './agreements.js';
import { actorAndAudit, addDays, notFound } from './common.js';
import { signedAgreementDetails } from './signedAgreement.js';

const refuse = (code: keyof typeof ERROR_MESSAGES & string, status = 422) => new DomainError(code, status, ERROR_MESSAGES[code] as string);

/** How many days before the watched completion date the completion_near ticket opens. */
export const COMPLETION_NEAR_DAYS = 30;

export interface BookingDates {
  /** The signed agreement's number as typed in it, if any. */
  agreementNo: string | null;
  agreementRevision: number;
  agreementStartOn: string | null;
  agreementCompletionOn: string | null;
  revisedCompletionOn: string | null;
  revisedNote: string | null;
  /** The revised date, or else the agreement's: the date the office is held to. */
  watchedCompletionOn: string | null;
  actualStartOn: string | null;
  actualCompletionOn: string | null;
}

type DateColumns = Pick<typeof bookings.$inferSelect, 'quotationId' | 'revisedCompletionOn' | 'revisedCompletionNote' | 'actualStartOn' | 'actualCompletionOn'>;

/**
 * The dates of a booking whose agreement revision is known (getBooking has it already). The
 * promised dates are read from that revision's draft and never copied, so the signed agreement
 * stays the one record of them. An externally prepared agreement (revision 0) has none.
 */
export async function datesOf(db: DbOrTx, b: DateColumns, agreementRevision: number): Promise<BookingDates> {
  let agreementStartOn: string | null = null;
  let agreementCompletionOn: string | null = null;
  let agreementNo: string | null = null;
  if (b.quotationId && agreementRevision > 0) {
    const a = await getAgreement(db, b.quotationId, agreementRevision);
    agreementStartOn = a.draft?.details.startDate || null;
    agreementCompletionOn = a.draft?.details.completionDate || null;
    agreementNo = a.draft?.details.number || null;
  }
  return {
    agreementNo,
    agreementRevision,
    agreementStartOn,
    agreementCompletionOn,
    revisedCompletionOn: b.revisedCompletionOn,
    revisedNote: b.revisedCompletionNote,
    watchedCompletionOn: b.revisedCompletionOn ?? agreementCompletionOn,
    actualStartOn: b.actualStartOn,
    actualCompletionOn: b.actualCompletionOn,
  };
}

/** Pass 10, 2.1: the booking's promised, revised and actual dates. */
export async function bookingDates(db: DbOrTx, bookingId: string): Promise<BookingDates> {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!b) throw notFound('Booking');
  const revision = b.kind === 'turnkey' && b.quotationId ? (await signedAgreementDetails(db, b.id, b.quotationId)).agreementRevision : 0;
  return datesOf(db, b, revision);
}

/**
 * The agreement's completion date of the booking aliased `b`, in SQL, by the same revision rule as
 * signedAgreementDetails: the signed copy on file, else the copy last withdrawn, else the latest
 * saved revision. Null for a unit sale or an agreement without the date.
 */
export const agreementCompletionSql: SQL = sql`(
  select nullif(ca.draft->'details'->>'completionDate', '')
  from construction_agreements ca
  where b.kind = 'turnkey' and ca.quotation_id = b.quotation_id and ca.revision = coalesce(
    (select s.agreement_revision from signed_construction_agreements s
      where s.booking_id = b.id and not exists (select 1 from signed_agreement_withdrawals x where x.signed_agreement_id = s.id) limit 1),
    (select s.agreement_revision from signed_construction_agreements s join signed_agreement_withdrawals x on x.signed_agreement_id = s.id
      where s.booking_id = b.id order by x.withdrawn_at desc limit 1),
    (select max(c2.revision) from construction_agreements c2 where c2.quotation_id = b.quotation_id)))`;

/** The watched completion date of the booking aliased `b`, as text (YYYY-MM-DD) or null. */
export const watchedCompletionSql: SQL = sql`coalesce(b.revised_completion_on::text, ${agreementCompletionSql})`;

/** Midnight IST at the start of a YYYY-MM-DD date. */
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));

/**
 * Source completion_near: a live booking whose watched completion date is set and whose actual
 * completion is empty, from 30 days before that date (the start of that day, IST). It names no
 * money, so it carries the project. Typing the actual completion, or a later revised date, clears it.
 */
registerEscalationSource('completion_near', {
  label: 'Promised completion near',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const rows = await db.execute<{ id: string; booking_no: string; project_id: string; project_code: string; watched: string }>(sql`
      select * from (
        select b.id, b.booking_no, b.project_id, p.code as project_code, ${watchedCompletionSql} as watched
        from bookings b join projects p on p.id = b.project_id
        where b.stage <> 'cancelled' and b.actual_completion_on is null
      ) x
      where x.watched is not null`);
    return rows.rows
      .map((r) => ({ ...r, from: addDays(r.watched, -COMPLETION_NEAR_DAYS) }))
      .filter((r) => r.from <= today)
      .map((r) => ({
        entityType: 'booking',
        entityId: r.id,
        title: `Promised completion ${dateText(r.watched)}: ${r.booking_no}, ${r.project_code}. Not recorded as finished.`,
        link: `/bookings/${r.id}`,
        projectId: r.project_id,
        since: startOfIstDay(r.from),
      }));
  },
});

const idParams = z.object({ id: z.string().uuid() });

/** PUT /api/bookings/:id/dates (bookings.manage): the actual dates and a revised completion date with its note. */
export async function bookingDateRoutes(app: FastifyInstance): Promise<void> {
  app.put('/api/bookings/:id/dates', { preHandler: [app.authenticate, requirePermission('bookings.manage')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = bookingDatesSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const today = todayIst();
    await app.db.transaction(async (tx) => {
      const [b] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update');
      if (!b) throw notFound('Booking');
      if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
      for (const d of [body.actualStartOn, body.actualCompletionOn]) if (d && d > today) throw refuse('DATE_IN_FUTURE');
      const before = { actualStartOn: b.actualStartOn, actualCompletionOn: b.actualCompletionOn, revisedCompletionOn: b.revisedCompletionOn, revisedNote: b.revisedCompletionNote };
      const after = { ...before };
      if (body.actualStartOn !== undefined) after.actualStartOn = body.actualStartOn;
      if (body.actualCompletionOn !== undefined) after.actualCompletionOn = body.actualCompletionOn;
      if (body.revisedCompletionOn === null) {
        after.revisedCompletionOn = null;
        after.revisedNote = null;
      } else if (body.revisedCompletionOn !== undefined || body.revisedNote != null) {
        // A new revised date, or a new note for it, is always typed with its reason.
        const note = body.revisedNote?.trim() ?? '';
        if (note.length < 5 || note.length > 300) throw refuse('REVISED_DATE_NEEDS_NOTE');
        after.revisedCompletionOn = body.revisedCompletionOn ?? b.revisedCompletionOn;
        if (!after.revisedCompletionOn) throw refuse('REVISED_DATE_NEEDS_NOTE');
        after.revisedNote = note;
      }
      if (after.actualStartOn && after.actualCompletionOn && after.actualCompletionOn < after.actualStartOn) throw refuse('ACTUAL_COMPLETION_BEFORE_START');
      await tx
        .update(bookings)
        .set({ actualStartOn: after.actualStartOn, actualCompletionOn: after.actualCompletionOn, revisedCompletionOn: after.revisedCompletionOn, revisedCompletionNote: after.revisedNote, updatedAt: new Date() })
        .where(eq(bookings.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'dates', entity: 'bookings', entityId: id, before, after });
    });
    return bookingDates(app.db, id);
  });
}
