import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, QA_STAGES, type QaStage, type Trade } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { projectInspectionPlan, qaInspections, qaTemplates } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';
import { activeProject, idParams } from '../inventory/common.js';
import { actorAndAudit } from '../procurement/common.js';
import { jobTradesOf } from '../site/tasks.js';

/**
 * Pass 11, 4.5 (research QA2): the checks planned for a site, in the order they are built.
 * The owner or a manager chooses them; starting an inspection with a planned checklist links
 * its row, and the plan shows Not started, Started {date} or the result. A row with an
 * inspection stays (409 PLAN_HAS_INSPECTION); one without needs no reason to remove.
 */
const planBody = z
  .object({
    templateIds: z.array(z.string().uuid()).max(100),
    /** The client stage each check is tied to, by template id. */
    stageNames: z.record(z.string().uuid(), z.string().trim().max(100).nullable()).optional(),
    /** Keep the order given instead of build order. */
    keepOrder: z.boolean().optional(),
  })
  .strict();

const stageRank = (s: QaStage) => QA_STAGES.indexOf(s);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

/** A linked inspection that was discarded frees its row again. */
const liveInspection = (status: string | null) => status !== null && status !== 'cancelled';

export async function inspectionPlan(db: DbOrTx, projectId: string) {
  const rows = await db
    .select({
      id: projectInspectionPlan.id,
      templateId: projectInspectionPlan.templateId,
      code: qaTemplates.code,
      templateName: qaTemplates.name,
      stage: qaTemplates.stage,
      seq: projectInspectionPlan.seq,
      stageName: projectInspectionPlan.stageName,
      inspectionId: projectInspectionPlan.inspectionId,
      inspectionNo: qaInspections.docNo,
      inspectionDate: qaInspections.inspectionDate,
      inspectionStatus: qaInspections.status,
      result: qaInspections.result,
    })
    .from(projectInspectionPlan)
    .innerJoin(qaTemplates, eq(qaTemplates.id, projectInspectionPlan.templateId))
    .leftJoin(qaInspections, eq(qaInspections.id, projectInspectionPlan.inspectionId))
    .where(and(eq(projectInspectionPlan.projectId, projectId), isNull(projectInspectionPlan.removedAt)))
    .orderBy(asc(projectInspectionPlan.seq));
  const out = rows.map((r) => {
    const live = liveInspection(r.inspectionStatus);
    const state = !live ? 'not_started' : r.inspectionStatus === 'posted' && r.result ? r.result : 'started';
    const label =
      state === 'not_started' ? 'Not started' : state === 'started' ? `Started ${dayText(r.inspectionDate!)}` : `${state === 'pass' ? 'Passed' : 'Failed'} ${dayText(r.inspectionDate!)}`;
    return { ...r, inspectionId: live ? r.inspectionId : null, state, label };
  });
  // With no plan yet: the active checklists, preselected in build order.
  const suggested =
    out.length > 0
      ? []
      : (await db.select({ id: qaTemplates.id, code: qaTemplates.code, name: qaTemplates.name, stage: qaTemplates.stage }).from(qaTemplates).where(eq(qaTemplates.active, true)))
          .sort((a, b) => stageRank(a.stage) - stageRank(b.stage) || a.code.localeCompare(b.code));
  return { projectId, rows: out, suggested };
}

/**
 * Pass 12, 3.10: on a works site, the active checklists whose trade is one of the job lines'
 * trades, in build order (breaking work first). The office saves them through the plan; nothing is
 * a gate.
 */
export async function suggestedByTrade(db: DbOrTx, projectId: string) {
  const trades = await jobTradesOf(db, projectId);
  if (trades.length === 0) return { projectId, trades, templates: [] };
  const rows = await db
    .select({ id: qaTemplates.id, code: qaTemplates.code, name: qaTemplates.name, stage: qaTemplates.stage, trade: qaTemplates.trade })
    .from(qaTemplates)
    .where(and(eq(qaTemplates.active, true), inArray(qaTemplates.trade, trades)));
  const first = (t: Trade | null) => (t === 'demolition' ? 0 : 1);
  rows.sort((a, b) => first(a.trade) - first(b.trade) || stageRank(a.stage) - stageRank(b.stage) || a.code.localeCompare(b.code));
  return { projectId, trades, templates: rows };
}

const hasInspection = (name: string) => new DomainError('PLAN_HAS_INSPECTION', 409, ERROR_MESSAGES.PLAN_HAS_INSPECTION(name));

/** Live rows of a site with their template name and whether a live inspection is linked, locked. */
async function lockedRows(tx: Tx, projectId: string) {
  const rows = await tx
    .select({ row: projectInspectionPlan, name: qaTemplates.name, status: qaInspections.status })
    .from(projectInspectionPlan)
    .innerJoin(qaTemplates, eq(qaTemplates.id, projectInspectionPlan.templateId))
    .leftJoin(qaInspections, eq(qaInspections.id, projectInspectionPlan.inspectionId))
    .where(and(eq(projectInspectionPlan.projectId, projectId), isNull(projectInspectionPlan.removedAt)))
    .orderBy(asc(projectInspectionPlan.id))
    .for('update', { of: projectInspectionPlan });
  return rows.map((r) => ({ ...r.row, name: r.name, started: liveInspection(r.status) }));
}

/**
 * Called when an inspection starts: links the site's planned row for its checklist, if that row
 * has no live inspection yet.
 */
export async function linkPlannedInspection(tx: Tx, projectId: string, templateId: string, inspectionId: string): Promise<void> {
  await tx.execute(sql`
    update ${projectInspectionPlan} set inspection_id = ${inspectionId}
    where id = (
      select p.id from ${projectInspectionPlan} p
      left join ${qaInspections} q on q.id = p.inspection_id
      where p.project_id = ${projectId} and p.template_id = ${templateId} and p.removed_at is null
        and (p.inspection_id is null or q.status = 'cancelled')
      order by p.seq limit 1
      for update of p
    )`);
}

export async function inspectionPlanRoutes(app: FastifyInstance): Promise<void> {
  const managers = [app.authenticate, requirePermission('quality.manage')];

  app.get('/api/projects/:id/inspection-plan', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    assertProjectAccess(req.user, id);
    return inspectionPlan(app.db, id);
  });

  // Pass 12, 3.10: the job's checklists, for "Use the job's checklists" (owner and manager).
  app.get('/api/projects/:id/inspection-plan/suggested', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    assertProjectAccess(req.user, id);
    return suggestedByTrade(app.db, id);
  });

  app.put('/api/projects/:id/inspection-plan', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = planBody.parse(req.body);
    const wanted = [...new Set(body.templateIds)];
    const { audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      await activeProject(tx, id, req.user);
      const templates = wanted.length ? await tx.select().from(qaTemplates).where(inArray(qaTemplates.id, wanted)) : [];
      if (templates.length !== wanted.length) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown checklist');
      const byId = new Map(templates.map((t) => [t.id, t]));
      const ordered = body.keepOrder ? wanted : [...wanted].sort((a, b) => stageRank(byId.get(a)!.stage) - stageRank(byId.get(b)!.stage) || wanted.indexOf(a) - wanted.indexOf(b));
      const live = await lockedRows(tx, id);
      const dropped = live.filter((r) => !wanted.includes(r.templateId));
      const started = dropped.find((r) => r.started);
      if (started) throw hasInspection(started.name);
      if (dropped.length) {
        await tx
          .update(projectInspectionPlan)
          .set({ removedAt: new Date(), removedBy: req.user.id })
          .where(inArray(projectInspectionPlan.id, dropped.map((r) => r.id)));
      }
      for (const [i, templateId] of ordered.entries()) {
        const stageName = body.stageNames && templateId in body.stageNames ? body.stageNames[templateId] || null : undefined;
        const row = live.find((r) => r.templateId === templateId);
        if (row) {
          await tx
            .update(projectInspectionPlan)
            .set({ seq: i + 1, ...(stageName !== undefined ? { stageName } : {}) })
            .where(eq(projectInspectionPlan.id, row.id));
        } else {
          await tx.insert(projectInspectionPlan).values({ projectId: id, templateId, seq: i + 1, stageName: stageName ?? null, createdBy: req.user.id });
        }
      }
      await writeAudit(tx, {
        actor: req.user,
        ...audit,
        action: 'update',
        entity: 'project_inspection_plan',
        entityId: id,
        before: { templateIds: live.map((r) => r.templateId) },
        after: { templateIds: ordered },
      });
    });
    return inspectionPlan(app.db, id);
  });

  app.delete('/api/inspection-plan/:id', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [found] = await tx.select().from(projectInspectionPlan).where(and(eq(projectInspectionPlan.id, id), isNull(projectInspectionPlan.removedAt)));
      if (!found) throw new DomainError('PLAN_ROW_NOT_FOUND', 404, ERROR_MESSAGES.PLAN_ROW_NOT_FOUND);
      assertProjectAccess(req.user, found.projectId);
      const row = (await lockedRows(tx, found.projectId)).find((r) => r.id === id);
      if (!row) throw new DomainError('PLAN_ROW_NOT_FOUND', 404, ERROR_MESSAGES.PLAN_ROW_NOT_FOUND);
      if (row.started) throw hasInspection(row.name);
      await tx.update(projectInspectionPlan).set({ removedAt: new Date(), removedBy: req.user.id }).where(eq(projectInspectionPlan.id, id));
      await writeAudit(tx, { actor: req.user, ...audit, action: 'remove', entity: 'project_inspection_plan', entityId: id, before: { templateId: row.templateId, projectId: row.projectId } });
      return inspectionPlan(tx, found.projectId);
    });
  });
}
