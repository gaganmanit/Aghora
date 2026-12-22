import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema, periodSchema, projectBudgetSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { todayIst } from '../approvals/workflow.js';
import { projectBudgets } from '../db/schema/analytics.js';
import { projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { analytics, budgetVsActual } from './analytics.js';
import { siteDayRoutes } from './siteDay.js';

const analyticsQuery = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    projectId: z.string().uuid().optional(),
    /** The GST return month to show (YYYY-MM); by default the last finished month in the period. */
    gstPeriod: periodSchema.optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'From must be on or before To', path: ['from'] });
const idParams = z.object({ id: z.string().uuid() });

/** M13 executive analytics and project budgets (read: reports.view; budgets: budgets.manage). */
export async function analyticsRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requirePermission('reports.view')];
  await siteDayRoutes(app);

  app.get('/api/analytics', { preHandler: readers }, async (req) => analytics(app.db, req.user, analyticsQuery.parse(req.query)));

  app.get('/api/analytics/budgets', { preHandler: readers }, async () => budgetVsActual(app.db, { to: todayIst() }));

  app.get('/api/projects/:id/budget', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await budgetVsActual(app.db, { projectId: id, to: todayIst() });
    if (!row) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
    return row;
  });

  /** Replaces the project's budget: heads left out are cleared. */
  app.put('/api/projects/:id/budget', { preHandler: [app.authenticate, requirePermission('budgets.manage')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = projectBudgetSchema.parse(req.body);
    const [project] = await app.db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
    await app.db.transaction(async (tx) => {
      const before = await tx.select().from(projectBudgets).where(eq(projectBudgets.projectId, id));
      await tx.delete(projectBudgets).where(eq(projectBudgets.projectId, id));
      const lines = body.lines.filter((l) => l.amountPaise > 0);
      if (lines.length > 0) {
        await tx.insert(projectBudgets).values(lines.map((l) => ({ projectId: id, head: l.head, amountPaise: l.amountPaise, updatedBy: req.user.id })));
      }
      await writeAudit(tx, {
        ...auditContext(req),
        action: 'update',
        entity: 'project_budgets',
        entityId: id,
        before: before.map((b) => ({ head: b.head, amountPaise: b.amountPaise })),
        after: { lines, note: body.note ?? null },
      });
    });
    const [row] = await budgetVsActual(app.db, { projectId: id, to: todayIst() });
    return row;
  });
}
