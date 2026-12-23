import type { FastifyInstance } from 'fastify';
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { assertProjectAccess } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { workOrderMilestones, workOrders } from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export interface StagePlanRow {
  workOrderId: string;
  workOrderNo: string | null;
  contractorName: string;
  name: string;
  dueDate: string | null;
  achievedOn: string | null;
  /** Done late: days after the due date. Pending and past due: days since. Otherwise null. */
  daysLate: number | null;
}

/**
 * Pass 8, 3.8: the site's stage plan, from the milestones of its issued work orders, by due date
 * (no date last). It names no money, so anyone with access to the site may read it.
 */
export async function stagePlan(db: DbOrTx, projectId: string, today = todayIst()): Promise<{ rows: StagePlanRow[] }> {
  const rows = await db
    .select({
      workOrderId: workOrders.id,
      workOrderNo: workOrders.docNo,
      contractorName: parties.name,
      name: workOrderMilestones.name,
      dueDate: workOrderMilestones.dueDate,
      achievedOn: workOrderMilestones.achievedOn,
      status: workOrderMilestones.status,
    })
    .from(workOrderMilestones)
    .innerJoin(workOrders, eq(workOrders.id, workOrderMilestones.workOrderId))
    .innerJoin(parties, eq(parties.id, workOrders.contractorId))
    .where(and(eq(workOrders.projectId, projectId), eq(workOrders.status, 'posted')))
    .orderBy(sql`${workOrderMilestones.dueDate} asc nulls last`, asc(workOrders.docNo), asc(workOrderMilestones.lineNo));
  return {
    rows: rows.map(({ status, ...r }) => {
      let daysLate: number | null = null;
      if (r.dueDate && status === 'achieved' && r.achievedOn && r.achievedOn > r.dueDate) daysLate = daysBetween(r.dueDate, r.achievedOn);
      if (r.dueDate && status === 'pending' && r.dueDate < today) daysLate = daysBetween(r.dueDate, today);
      return { ...r, daysLate };
    }),
  };
}

/** The next pending stages of the site's open orders, by due date (no date last): for the client's update. */
export async function nextStages(db: DbOrTx, projectId: string, limit = 3): Promise<Array<{ name: string; plannedDate: string | null }>> {
  return db
    .select({ name: workOrderMilestones.name, plannedDate: workOrderMilestones.dueDate })
    .from(workOrderMilestones)
    .innerJoin(workOrders, eq(workOrders.id, workOrderMilestones.workOrderId))
    .where(and(eq(workOrders.projectId, projectId), eq(workOrders.status, 'posted'), eq(workOrders.workStatus, 'open'), eq(workOrderMilestones.status, 'pending')))
    .orderBy(sql`${workOrderMilestones.dueDate} asc nulls last`, asc(workOrderMilestones.lineNo))
    .limit(limit);
}

/**
 * A pending stage of an open, issued order past its due date, from the day after it (IST).
 * Marking the stage achieved, or closing the order, resolves it. It carries the site and no
 * money, so the site's supervisor sees it.
 */
registerEscalationSource('stage_late', {
  label: 'Stage past its due date',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const rows = await db
      .select({
        id: workOrderMilestones.id,
        name: workOrderMilestones.name,
        dueDate: workOrderMilestones.dueDate,
        woId: workOrders.id,
        woNo: workOrders.docNo,
        projectId: workOrders.projectId,
        projectCode: projects.code,
      })
      .from(workOrderMilestones)
      .innerJoin(workOrders, eq(workOrders.id, workOrderMilestones.workOrderId))
      .innerJoin(projects, eq(projects.id, workOrders.projectId))
      .where(and(eq(workOrders.status, 'posted'), eq(workOrders.workStatus, 'open'), eq(workOrderMilestones.status, 'pending'), lt(workOrderMilestones.dueDate, today)));
    return rows.map((r) => ({
      entityType: 'work_order_milestone',
      entityId: r.id,
      title: `Stage past its due date: ${r.name}, ${r.woNo ?? 'work order'}, ${r.projectCode}, due ${dateText(r.dueDate!)}`,
      link: `/stage-plan?projectId=${r.projectId}`,
      projectId: r.projectId,
      since: new Date(Date.parse(`${addDays(r.dueDate!, 1)}T00:00:00+05:30`)),
    }));
  },
});

const params = z.object({ id: z.string().uuid() });

export async function stagePlanRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:id/stage-plan', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = params.parse(req.params);
    assertProjectAccess(req.user, id);
    const [project] = await app.db.select({ id: projects.id, code: projects.code, name: projects.name }).from(projects).where(eq(projects.id, id));
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
    return { project, today: todayIst(), ...(await stagePlan(app.db, id)) };
  });
}
