import { and, eq, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { QA_STAGE_LABEL } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { projects } from '../db/schema/masters.js';
import { dlpTickets, handovers, qaInspections, snags, warranties } from '../db/schema/quality.js';

/** Midnight IST at the start of a YYYY-MM-DD date. */
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Snags not closed whose due date has passed (today in IST is later), timed from the start
 * of the day after the due date.
 */
registerEscalationSource('snag_overdue', {
  label: 'Snag past due date',
  async list(db, _rule, now) {
    const rows = await db
      .select({ id: snags.id, docNo: snags.docNo, unit: snags.unit, location: snags.location, dueDate: snags.dueDate, projectId: snags.projectId, projectCode: projects.code })
      .from(snags)
      .innerJoin(projects, eq(projects.id, snags.projectId))
      .where(and(ne(snags.status, 'closed'), isNotNull(snags.dueDate), lt(snags.dueDate, todayIst(now))));
    return rows.map((s) => ({
      entityType: 'snag',
      entityId: s.id,
      title: `Snag past due date: ${s.docNo}, ${s.projectCode} ${s.unit}, ${s.location} (due ${dateText(s.dueDate)})`,
      link: `/snags/${s.id}`,
      projectId: s.projectId,
      since: startOfIstDay(nextDay(s.dueDate!)),
    }));
  },
});

/**
 * Signed-off failed inspections that no passing re-inspection has cleared, timed from the
 * sign-off. The rule's level 1 hours say how long a failure may wait.
 */
registerEscalationSource('qa_failure_open', {
  label: 'Failed inspection not re-inspected',
  async list(db) {
    const rows = await db
      .select({ id: qaInspections.id, docNo: qaInspections.docNo, stage: qaInspections.stage, location: qaInspections.location, milestone: qaInspections.milestone, projectId: qaInspections.projectId, projectCode: projects.code, postedAt: qaInspections.postedAt, createdAt: qaInspections.createdAt })
      .from(qaInspections)
      .innerJoin(projects, eq(projects.id, qaInspections.projectId))
      .where(and(eq(qaInspections.status, 'posted'), eq(qaInspections.result, 'fail'), isNull(qaInspections.resolvedBy)));
    return rows.map((q) => ({
      entityType: 'qa_inspection',
      entityId: q.id,
      title: `Failed inspection not re-inspected: ${q.docNo ?? 'Inspection'}, ${q.projectCode} ${QA_STAGE_LABEL[q.stage]}, ${q.location}${q.milestone ? ` (${q.milestone})` : ''}`,
      link: `/quality/${q.id}`,
      projectId: q.projectId,
      since: q.postedAt ?? q.createdAt,
    }));
  },
});

/** Up to 60 characters of a description, cut with "…". */
const upTo60 = (text: string) => (text.length > 60 ? `${text.slice(0, 59)}…` : text);

/**
 * Pass 10, 4.4 (research QA1): defect tickets not closed whose due date has passed, timed from
 * the start (IST) of the day after the due date, as snags are. Names no money; carries the project.
 */
registerEscalationSource('dlp_ticket_overdue', {
  label: 'Defect ticket past due date',
  async list(db, _rule, now) {
    const rows = await db
      .select({ id: dlpTickets.id, docNo: dlpTickets.docNo, description: dlpTickets.description, dueDate: dlpTickets.dueDate, projectId: dlpTickets.projectId, projectCode: projects.code, unit: handovers.unit })
      .from(dlpTickets)
      .innerJoin(handovers, eq(handovers.id, dlpTickets.handoverId))
      .innerJoin(projects, eq(projects.id, dlpTickets.projectId))
      .where(and(ne(dlpTickets.status, 'closed'), lt(dlpTickets.dueDate, todayIst(now))));
    return rows.map((t) => ({
      entityType: 'dlp_ticket',
      entityId: t.id,
      title: `Defect ticket past due date: ${t.docNo}, ${t.projectCode} ${t.unit}, ${upTo60(t.description)} (due ${dateText(t.dueDate)})`,
      link: `/handover/tickets/${t.id}`,
      projectId: t.projectId,
      since: startOfIstDay(nextDay(t.dueDate)),
    }));
  },
});

/** Days in the window either side of the end of the defect repair period. */
export const DLP_ENDING_DAYS = 30;
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Pass 10, 4.5 (research QA3): an issued handover whose defect repair period ends within 30 days,
 * or ended up to 30 days ago, and whose end inspection with the client is not recorded. Timed from
 * the start (IST) of the 30th day before the end. Recording the inspection resolves it; so does
 * the 30th day after the end. Names no money; carries the project.
 */
registerEscalationSource('dlp_ending', {
  label: 'Defect repair period ending',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const rows = await db
      .select({
        id: handovers.id, unit: handovers.unit, dlpEndsOn: handovers.dlpEndsOn, projectId: handovers.projectId, projectCode: projects.code,
        openTickets: sql<number>`(select count(*)::int from ${dlpTickets} t where t.handover_id = ${handovers.id} and t.status <> 'closed')`,
        warranties: sql<number>`(select count(*)::int from ${warranties} w where w.project_id = ${handovers.projectId} and w.active
          and w.ends_on >= ${handovers.handoverDate} and (w.unit is null or lower(regexp_replace(trim(w.unit), '\\s+', ' ', 'g')) = ${handovers.unitKey}))`,
      })
      .from(handovers)
      .innerJoin(projects, eq(projects.id, handovers.projectId))
      .where(and(eq(handovers.status, 'posted'), isNull(handovers.dlpEndInspectedOn),
        sql`${handovers.dlpEndsOn} - ${sql.raw(String(DLP_ENDING_DAYS))} <= ${today}::date`, sql`${handovers.dlpEndsOn} + ${sql.raw(String(DLP_ENDING_DAYS))} > ${today}::date`));
    return rows.map((h) => ({
      entityType: 'handover',
      entityId: h.id,
      title: `Defect repair period ends ${dateText(h.dlpEndsOn)}: ${h.projectCode} ${h.unit}. Inspect with the client. ${h.openTickets} ${h.openTickets === 1 ? 'ticket' : 'tickets'} open, ${h.warranties} ${h.warranties === 1 ? 'warranty' : 'warranties'}.`,
      link: `/handover/${h.id}`,
      projectId: h.projectId,
      since: startOfIstDay(plusDays(h.dlpEndsOn, -DLP_ENDING_DAYS)),
    }));
  },
});
