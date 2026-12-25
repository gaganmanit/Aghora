import type { FastifyInstance } from 'fastify';
import { and, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { LEAD_STAGES, OPEN_LEAD_STAGES, type LeadStage, type LostReason } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { bookings, leadFollowUps, leads, quotations, quotationTiers, units } from '../db/schema/sales.js';
import { commissionTotals } from './commissions.js';
import { addDays, monthStart, officeOnly } from './common.js';
import { receivablesAging } from './receivables.js';

/**
 * Sales KPIs: leads by stage, follow-ups overdue / due today, quotations sent and won (value:
 * the Smart tier for sent quotes as the middle reference, the accepted tier for won ones),
 * conversion (won ÷ closed leads), bookings this month, receivables aging, commission.
 */
/**
 * Pass 8, 2.2: why we lost, last 90 days (IST): leads lost in the window by their reason, and
 * quotations declined in the window whose lead is not lost (a lost lead counts once, as a lead).
 * Rows from before the list count as "not_given". Only reasons with a count appear.
 */
export async function lostByReason(db: DbOrTx, today = todayIst()): Promise<Partial<Record<LostReason | 'not_given', number>>> {
  const since = sql`(${addDays(today, -90)}::date::timestamp at time zone 'Asia/Kolkata')`;
  const rows = await db.execute<{ code: string | null; n: number }>(sql`
    select code, count(*)::int as n from (
      select l.lost_reason_code as code from leads l where l.stage = 'lost' and l.stage_changed_at >= ${since}
      union all
      select q.decline_reason_code from quotations q join leads l on l.id = q.lead_id
      where q.outcome = 'declined' and q.outcome_at >= ${since} and l.stage <> 'lost'
    ) x group by code`);
  return Object.fromEntries(rows.rows.map((r) => [r.code ?? 'not_given', Number(r.n)]));
}

export async function salesSummary(db: DbOrTx, today = todayIst()) {
  const stageRows = await db.select({ stage: leads.stage, n: sql<number>`count(*)::int` }).from(leads).groupBy(leads.stage);
  const leadsByStage = Object.fromEntries(LEAD_STAGES.map((s) => [s, stageRows.find((r) => r.stage === s)?.n ?? 0])) as Record<LeadStage, number>;
  const [fu] = await db
    .select({
      overdue: sql<number>`count(*) filter (where ${leadFollowUps.dueDate} < ${today})::int`,
      today: sql<number>`count(*) filter (where ${leadFollowUps.dueDate} = ${today})::int`,
    })
    .from(leadFollowUps)
    .where(eq(leadFollowUps.status, 'open'));

  // Keep accepted totals unchanged. Open client work also needs a live lead, current
  // validity and the same live-version test as getQuotation, including draft revisions.
  const open = and(
    isNull(quotations.outcome),
    gte(quotations.validUntil, today),
    inArray(leads.stage, OPEN_LEAD_STAGES),
    sql`not exists (select 1 from quotations n
      where n.lead_id = ${quotations.leadId} and n.doc_no = ${quotations.docNo}
        and n.version > ${quotations.version} and n.status <> 'cancelled')`,
  );
  const won = eq(quotations.outcome, 'accepted');
  // Exactly one price per document. Aggregate in PostgreSQL so large histories
  // never expand into a query parameter and a tier-array scan per quotation.
  const [sent] = await db
    .select({
      sentOpen: sql<number>`count(*) filter (where ${quotations.outcome} is null)::int`,
      // Pass 11, 2b.8: a works quotation counts its own total (it has no tiers).
      sentOpenValuePaise: sql<number>`coalesce(sum(coalesce(${quotations.worksTotalPaise}, ${quotationTiers.totalPaise})) filter (where ${quotations.outcome} is null), 0)`.mapWith(Number),
      won: sql<number>`count(*) filter (where ${won})::int`,
      wonValuePaise: sql<number>`coalesce(sum(coalesce(${quotations.worksTotalPaise}, ${quotationTiers.totalPaise})) filter (where ${won}), 0)`.mapWith(Number),
    })
    .from(quotations)
    .innerJoin(leads, eq(leads.id, quotations.leadId))
    .leftJoin(quotationTiers, and(
      eq(quotationTiers.quotationId, quotations.id),
      sql`${quotationTiers.tier} = case when ${won} then ${quotations.acceptedTier} else 'smart' end`,
    ))
    .where(and(eq(quotations.status, 'posted'), isNotNull(quotations.sentAt), or(open, won)));
  const [awaiting] = await db.select({ n: sql<number>`count(*)::int` }).from(quotations).where(eq(quotations.status, 'submitted'));
  // Sent, still open with the client, and lapsing within a week (Pass 7, 2.3).
  const [expiring] = await db.select({ n: sql<number>`count(*)::int` }).from(quotations)
    .innerJoin(leads, eq(leads.id, quotations.leadId))
    .where(and(eq(quotations.status, 'posted'), isNotNull(quotations.sentAt), open, lte(quotations.validUntil, addDays(today, 7))));

  const closed = leadsByStage.won + leadsByStage.lost;
  const month = monthStart(today);
  const [bk] = await db
    .select({ n: sql<number>`count(*)::int`, value: sql<number>`coalesce(sum(${bookings.agreementValuePaise}), 0)::bigint`.mapWith(Number) })
    .from(bookings)
    .where(and(ne(bookings.stage, 'cancelled'), gte(bookings.bookingDate, month), lte(bookings.bookingDate, today)));
  const [pre] = await db.select({ n: sql<number>`count(*)::int` }).from(bookings).where(eq(bookings.stage, 'pre_booking'));
  const [holds] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(bookings)
    .where(and(eq(bookings.stage, 'pre_booking'), sql`${bookings.holdUntil} < ${today}`));
  const unitRows = await db.select({ status: units.status, n: sql<number>`count(*)::int` }).from(units).groupBy(units.status);
  const aging = await receivablesAging(db, today);
  return {
    asOf: today,
    leads: {
      byStage: leadsByStage,
      open: OPEN_LEAD_STAGES.reduce((s, k) => s + leadsByStage[k], 0),
      total: Object.values(leadsByStage).reduce((s, n) => s + n, 0),
    },
    followUps: { overdue: fu?.overdue ?? 0, dueToday: fu?.today ?? 0 },
    quotes: {
      awaitingApproval: awaiting?.n ?? 0,
      ...sent!,
      quotesExpiringIn7Days: expiring?.n ?? 0,
    },
    /** Won leads as a share of leads closed (won + lost), in basis points; null before any closes. */
    conversionBps: closed === 0 ? null : Math.round((leadsByStage.won * 10000) / closed),
    lostByReason: await lostByReason(db, today),
    bookings: { thisMonth: bk?.n ?? 0, thisMonthValuePaise: bk?.value ?? 0, preBookings: pre?.n ?? 0, expiredHolds: holds?.n ?? 0 },
    units: Object.fromEntries(['available', 'held', 'booked', 'sold'].map((s) => [s, unitRows.find((r) => r.status === s)?.n ?? 0])),
    receivables: aging.totals,
    commission: await commissionTotals(db),
  };
}

export async function salesSummaryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/sales/summary', { preHandler: officeOnly(app) }, async () =>
    app.db.transaction(tx => salesSummary(tx), { isolationLevel: 'repeatable read', accessMode: 'read only' }));
}
