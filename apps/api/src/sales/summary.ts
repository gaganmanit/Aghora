import type { FastifyInstance } from 'fastify';
import { and, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import { LEAD_STAGES, OPEN_LEAD_STAGES, type LeadStage } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { bookings, leadFollowUps, leads, quotations, quotationTiers, units } from '../db/schema/sales.js';
import { commissionTotals } from './commissions.js';
import { monthStart, officeOnly } from './common.js';
import { receivablesAging } from './receivables.js';

/**
 * Sales KPIs: leads by stage, follow-ups overdue / due today, quotations sent and won (value:
 * the Smart tier for sent quotes as the middle reference, the accepted tier for won ones),
 * conversion (won ÷ closed leads), bookings this month, receivables aging, commission.
 */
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

  // Approved quotations that went to clients; versions superseded by a newer one are not counted twice.
  const sentRows = await db
    .select({ id: quotations.id, outcome: quotations.outcome, acceptedTier: quotations.acceptedTier, recommendedTier: quotations.recommendedTier })
    .from(quotations)
    .where(and(eq(quotations.status, 'posted'), sql`${quotations.sentAt} is not null`, sql`${quotations.outcome} is distinct from 'superseded'`));
  const tiers = sentRows.length
    ? await db.select({ quotationId: quotationTiers.quotationId, tier: quotationTiers.tier, totalPaise: quotationTiers.totalPaise }).from(quotationTiers).where(inArray(quotationTiers.quotationId, sentRows.map((r) => r.id)))
    : [];
  const valueOf = (id: string, tier: string) => tiers.find((t) => t.quotationId === id && t.tier === tier)?.totalPaise ?? 0;
  const open = sentRows.filter((r) => !r.outcome);
  const won = sentRows.filter((r) => r.outcome === 'accepted');
  const [awaiting] = await db.select({ n: sql<number>`count(*)::int` }).from(quotations).where(eq(quotations.status, 'submitted'));

  const closed = leadsByStage.won + leadsByStage.lost;
  const month = monthStart(today);
  const [bk] = await db
    .select({ n: sql<number>`count(*)::int`, value: sql<number>`coalesce(sum(${bookings.agreementValuePaise}), 0)::bigint`.mapWith(Number) })
    .from(bookings)
    .where(and(ne(bookings.stage, 'cancelled'), gte(bookings.bookingDate, month)));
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
      sentOpen: open.length,
      sentOpenValuePaise: open.reduce((s, r) => s + valueOf(r.id, r.recommendedTier), 0),
      won: won.length,
      wonValuePaise: won.reduce((s, r) => s + valueOf(r.id, r.acceptedTier!), 0),
    },
    /** Won leads as a share of leads closed (won + lost), in basis points; null before any closes. */
    conversionBps: closed === 0 ? null : Math.round((leadsByStage.won * 10000) / closed),
    bookings: { thisMonth: bk?.n ?? 0, thisMonthValuePaise: bk?.value ?? 0, preBookings: pre?.n ?? 0, expiredHolds: holds?.n ?? 0 },
    units: Object.fromEntries(['available', 'held', 'booked', 'sold'].map((s) => [s, unitRows.find((r) => r.status === s)?.n ?? 0])),
    receivables: aging.totals,
    commission: await commissionTotals(db),
  };
}

export async function salesSummaryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/sales/summary', { preHandler: officeOnly(app) }, async () => salesSummary(app.db));
}
