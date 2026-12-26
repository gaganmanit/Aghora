import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { TRADE_LABEL, type Trade } from '@aghora/shared';
import { registerEscalationSource, registerEvaluatorStep } from '../alerts/escalations.js';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import type { DbOrTx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { parties } from '../db/schema/masters.js';
import { handovers } from '../db/schema/quality.js';
import { afterJobAsks, bookings, leads, quotationLines, quotations, worksFinalAccounts } from '../db/schema/sales.js';
import { getSetting } from '../masters/settings.js';
import { clipShare, pickLanguage, shareLangQuery, shareText, type ShareLang } from '../messages/shareTexts.js';
import { jobStatus } from '../works/list.js';
import { addDays, notFound, officeOnly } from './common.js';

/**
 * Pass 13, 2.6 (research B4): a week after a job, thank the client and ask for a referral. When a
 * works job reads Settled or a turnkey house is handed over, an ask falls due 7 days later, unless
 * the same client had one due in the 6 months before (Claude's call, owner can change: Jobber's one
 * request per client per 6 months; a week lets snags settle). An ask not made is kept with its
 * reason, so it is never made later. Source after_job_follow_up lists each ask due to the manager
 * until someone presses Done. Nothing is sent by itself: the office shares the text on WhatsApp.
 */

export const AFTER_JOB_DAYS = 7;
export const AFTER_JOB_GAP_MONTHS = 6;

/** Works bookings whose final account is signed and turnkey bookings with a posted handover, not yet considered. */
async function candidates(db: DbOrTx, today: string): Promise<Array<{ bookingId: string; partyId: string; endedOn: string }>> {
  const asked = db.select({ id: afterJobAsks.bookingId }).from(afterJobAsks);
  const works = await db
    .select({ bookingId: bookings.id, partyId: bookings.clientPartyId })
    .from(bookings)
    .innerJoin(quotations, eq(quotations.id, bookings.quotationId))
    .innerJoin(worksFinalAccounts, and(eq(worksFinalAccounts.bookingId, bookings.id), eq(worksFinalAccounts.status, 'signed')))
    .where(and(eq(quotations.kind, 'works'), ne(bookings.stage, 'cancelled'), sql`${bookings.id} not in (${asked})`));
  const out: Array<{ bookingId: string; partyId: string; endedOn: string }> = [];
  // Settled is read, not stored: the day the step first sees it is the day it ended.
  for (const w of works) if ((await jobStatus(db, w.bookingId)) === 'settled') out.push({ ...w, endedOn: today });
  const houses = await db.execute<{ booking_id: string; party_id: string; ended_on: string }>(sql`
    select b.id as booking_id, b.client_party_id as party_id, max(h.handover_date)::text as ended_on
    from bookings b
    join handovers h on h.status = 'posted' and h.kind = 'unit' and (h.booking_id = b.id or (h.booking_id is null and h.project_id = b.project_id))
    where b.kind = 'turnkey' and b.stage <> 'cancelled'
      and not exists (select 1 from quotations q where q.id = b.quotation_id and q.kind = 'works')
      and not exists (select 1 from after_job_asks a where a.booking_id = b.id)
    group by b.id, b.client_party_id`);
  for (const h of houses.rows) out.push({ bookingId: h.booking_id, partyId: h.party_id, endedOn: h.ended_on });
  return out;
}

/** Makes the asks for jobs that ended; returns how many it made (not counting those held back). */
export async function makeAfterJobAsks(db: DbOrTx, now = new Date()): Promise<number> {
  let made = 0;
  for (const c of await candidates(db, todayIst(now))) {
    const dueOn = addDays(c.endedOn, AFTER_JOB_DAYS);
    const [recent] = await db
      .select({ bookingNo: bookings.bookingNo, dueOn: afterJobAsks.dueOn })
      .from(afterJobAsks)
      .innerJoin(bookings, eq(bookings.id, afterJobAsks.bookingId))
      .where(and(eq(afterJobAsks.partyId, c.partyId), isNull(afterJobAsks.skippedReason), sql`${afterJobAsks.dueOn} > (${dueOn}::date - interval '${sql.raw(String(AFTER_JOB_GAP_MONTHS))} months')`));
    const skippedReason = recent ? `Asked within ${AFTER_JOB_GAP_MONTHS} months (${recent.bookingNo}, due ${recent.dueOn})` : null;
    const rows = await db.insert(afterJobAsks).values({ bookingId: c.bookingId, partyId: c.partyId, dueOn, skippedReason }).onConflictDoNothing().returning({ id: afterJobAsks.bookingId });
    if (rows.length && !skippedReason) made++;
  }
  return made;
}

registerEvaluatorStep('after-job-asks', async (db, now) => {
  await makeAfterJobAsks(db, now);
  // Asks reach people through the escalation rule; the step itself sends nothing.
  return 0;
});

/** Source after_job_follow_up: an ask due and not done, from the start of its day (IST). */
registerEscalationSource('after_job_follow_up', {
  label: 'Ask for a referral',
  async list(db, _rule, now) {
    const rows = await db
      .select({ bookingId: afterJobAsks.bookingId, dueOn: afterJobAsks.dueOn, bookingNo: bookings.bookingNo, projectId: bookings.projectId, client: parties.name })
      .from(afterJobAsks)
      .innerJoin(bookings, eq(bookings.id, afterJobAsks.bookingId))
      .innerJoin(parties, eq(parties.id, afterJobAsks.partyId))
      .where(and(isNull(afterJobAsks.doneAt), isNull(afterJobAsks.skippedReason), sql`${afterJobAsks.dueOn} <= ${todayIst(now)}`));
    return rows.map((r) => ({
      entityType: 'after_job_ask',
      entityId: r.bookingId,
      title: `Ask for a referral: ${r.client}, ${r.bookingNo}`,
      link: `/bookings/${r.bookingId}`,
      projectId: r.projectId,
      since: new Date(Date.parse(`${r.dueOn}T00:00:00+05:30`)),
    }));
  },
});

/** The thank-you with a request for a referral, and the review link when Settings has one. */
export async function afterJobText(db: DbOrTx, bookingId: string, asked?: ShareLang) {
  const [b] = await db
    .select({ id: bookings.id, partyId: bookings.clientPartyId, client: parties.name, phone: parties.phone, quotationId: bookings.quotationId, kind: quotations.kind })
    .from(bookings)
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .leftJoin(quotations, eq(quotations.id, bookings.quotationId))
    .where(eq(bookings.id, bookingId));
  if (!b) throw notFound('Booking');
  const lang = await pickLanguage(db, b.partyId, asked);
  const company = (await getSetting<string | null>(db, 'company.name').catch(() => null)) || 'Aghora Buildcon';
  const url = await getSetting<string | null>(db, 'company.google_review_url').catch(() => null);
  let job = shareText(lang, 'after_job_house');
  if (b.kind === 'works' && b.quotationId) {
    const trades = await db.selectDistinct({ trade: quotationLines.trade }).from(quotationLines).where(and(eq(quotationLines.quotationId, b.quotationId), eq(quotationLines.optional, false)));
    const names = trades.map((t) => t.trade).filter((t): t is Trade => !!t).map((t) => TRADE_LABEL[t].toLowerCase());
    if (names.length) job = shareText(lang, 'after_job_works', { trades: names.join(', ') });
  }
  const text = shareText(lang, 'after_job', { client: b.client, company, job, review: url ? shareText(lang, 'after_job_review', { url }) : '' });
  return { phone: b.phone, text: clipShare(text, lang), lang };
}

export async function afterJobRoutes(app: FastifyInstance): Promise<void> {
  const params = z.object({ id: z.string().uuid() });

  app.get('/api/bookings/:id/after-job', { preHandler: officeOnly(app) }, async (req) => {
    const { id } = params.parse(req.params);
    const [ask] = await app.db
      .select({ dueOn: afterJobAsks.dueOn, doneAt: afterJobAsks.doneAt, doneByName: users.name, skippedReason: afterJobAsks.skippedReason })
      .from(afterJobAsks)
      .leftJoin(users, eq(users.id, afterJobAsks.doneBy))
      .where(eq(afterJobAsks.bookingId, id));
    if (!ask) return { ask: null };
    const share = ask.skippedReason || ask.doneAt ? null : await afterJobText(app.db, id, shareLangQuery.parse(req.query ?? {}).lang);
    return { ask: { ...ask, due: ask.dueOn <= todayIst() }, ...share };
  });

  app.post('/api/bookings/:id/after-job/done', { preHandler: officeOnly(app) }, async (req) => {
    const { id } = params.parse(req.params);
    return app.db.transaction(async (tx) => {
      const [ask] = await tx.select().from(afterJobAsks).where(eq(afterJobAsks.bookingId, id)).for('update');
      if (!ask || ask.skippedReason) throw notFound('Ask for a referral');
      if (!ask.doneAt) {
        await tx.update(afterJobAsks).set({ doneAt: new Date(), doneBy: req.user.id }).where(eq(afterJobAsks.bookingId, id));
        await writeAudit(tx, { ...auditContext(req), action: 'after_job_done', entity: 'after_job_asks', entityId: id, before: { doneAt: null }, after: { doneBy: req.user.id } });
      }
      return { done: true };
    });
  });

  /** Pass 13, 2.6: the leads a client sent us, and how many were booked. */
  app.get('/api/parties/:id/referrals', { preHandler: officeOnly(app) }, async (req) => {
    const { id } = params.parse(req.params);
    const rows = await app.db
      .select({ id: leads.id, leadNo: leads.leadNo, name: leads.name, stage: leads.stage, createdAt: leads.createdAt })
      .from(leads)
      .where(eq(leads.referredByPartyId, id))
      .orderBy(leads.createdAt);
    const won = rows.filter((r) => r.stage === 'won');
    const booked = rows.length
      ? await app.db
          .select({ leadId: bookings.leadId })
          .from(bookings)
          .where(and(inArray(bookings.leadId, rows.map((r) => r.id)), ne(bookings.stage, 'cancelled')))
      : [];
    const bookedIds = new Set([...won.map((r) => r.id), ...booked.map((b) => b.leadId!)]);
    return { sent: rows.length, booked: bookedIds.size, leads: rows.map((r) => ({ ...r, booked: bookedIds.has(r.id) })) };
  });
}
