import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNotNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { BUDGET_HEADS, budgetFromQuotationSchema, dateSchema, ERROR_MESSAGES, periodSchema, projectBudgetSchema, type BudgetHead, type BudgetSplit } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { todayIst } from '../approvals/workflow.js';
import { projectBudgets } from '../db/schema/analytics.js';
import { projects } from '../db/schema/masters.js';
import { bookings, quotations, quotationTiers } from '../db/schema/sales.js';
import { getSetting } from '../masters/settings.js';
import { DomainError } from '../errors.js';
import { isWorksBooking } from '../works/jobLines.js';
import { jobBudgetPaise } from '../works/costs.js';
import { analytics, budgetVsActual } from './analytics.js';
import { monthCloseRoutes } from './monthClose.js';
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
  await monthCloseRoutes(app);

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

  /**
   * Pass 8, 4.7 (research AN1): budget = the quotation's cost rate × built-up area, split across
   * the heads by the setting `budget.split_bps`. Uses the project's live turnkey booking made from
   * a quotation (the latest), and its tier. Rounding leaves the remainder on material. Audited as
   * the PUT is.
   */
  app.post('/api/projects/:id/budget/from-quotation', { preHandler: [app.authenticate, requirePermission('budgets.manage')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { replace } = budgetFromQuotationSchema.parse(req.body ?? {});
    const [project] = await app.db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
    const split = await getSetting<BudgetSplit | null>(app.db, 'budget.split_bps').catch(() => null);
    if (!split) throw new DomainError('BUDGET_SPLIT_NOT_SET', 409, ERROR_MESSAGES.BUDGET_SPLIT_NOT_SET);
    // Pass 12, 4.6: when the project's latest live booking is trade works, its job lines at our cost.
    const [latest] = await app.db
      .select({ id: bookings.id, bookingNo: bookings.bookingNo, quotationId: bookings.quotationId })
      .from(bookings)
      .where(and(eq(bookings.projectId, id), ne(bookings.stage, 'cancelled'), isNotNull(bookings.quotationId)))
      .orderBy(desc(bookings.bookingDate), desc(bookings.createdAt))
      .limit(1);
    let totalPaise: number;
    let notInBudget: Array<{ lineNo: number; description: string }> = [];
    let source: Record<string, unknown>;
    if (latest && (await isWorksBooking(app.db, latest.id))) {
      const job = await jobBudgetPaise(app.db, latest.id);
      if (job.totalPaise === 0) throw new DomainError('NO_QUOTE_COST', 409, ERROR_MESSAGES.NO_QUOTE_COST);
      totalPaise = job.totalPaise;
      notInBudget = job.notInBudget;
      source = { source: 'job_lines', bookingNo: latest.bookingNo, quotationId: latest.quotationId, notInBudget };
    } else {
      const [quoted] = await app.db
        .select({ bookingNo: bookings.bookingNo, quotationId: quotations.id, tier: bookings.tier, sqft: quotations.builtUpSqft, costRatePaise: quotationTiers.costRatePaise })
        .from(bookings)
        .innerJoin(quotations, eq(quotations.id, bookings.quotationId))
        .innerJoin(quotationTiers, and(eq(quotationTiers.quotationId, quotations.id), eq(quotationTiers.tier, bookings.tier)))
        .where(and(eq(bookings.projectId, id), eq(bookings.kind, 'turnkey'), ne(bookings.stage, 'cancelled'), isNotNull(bookings.quotationId)))
        .orderBy(desc(bookings.bookingDate), desc(bookings.createdAt))
        .limit(1);
      if (!quoted) throw new DomainError('NO_QUOTED_BOOKING', 409, ERROR_MESSAGES.NO_QUOTED_BOOKING);
      if (quoted.costRatePaise === null || quoted.costRatePaise === undefined) throw new DomainError('NO_QUOTE_COST', 409, ERROR_MESSAGES.NO_QUOTE_COST);
      // Whole paise: cost rate per sq ft × area (3 decimals), rounded once.
      totalPaise = Math.round(quoted.costRatePaise * Number(quoted.sqft));
      source = { source: 'quotation', bookingNo: quoted.bookingNo, quotationId: quoted.quotationId, tier: quoted.tier, builtUpSqft: quoted.sqft, costRatePaise: quoted.costRatePaise };
    }
    const lines = BUDGET_HEADS.map((head) => ({ head, amountPaise: Math.floor((totalPaise * (split[head] ?? 0)) / 10000) }));
    const material = lines.find((l) => l.head === 'material')!;
    material.amountPaise += totalPaise - lines.reduce((s, l) => s + l.amountPaise, 0);
    await app.db.transaction(async (tx) => {
      const before = await tx.select().from(projectBudgets).where(eq(projectBudgets.projectId, id)).for('update');
      if (before.length > 0 && !replace) throw new DomainError('BUDGET_EXISTS', 409, ERROR_MESSAGES.BUDGET_EXISTS);
      await tx.delete(projectBudgets).where(eq(projectBudgets.projectId, id));
      const kept = lines.filter((l) => l.amountPaise > 0);
      if (kept.length > 0) await tx.insert(projectBudgets).values(kept.map((l) => ({ projectId: id, head: l.head as BudgetHead, amountPaise: l.amountPaise, updatedBy: req.user.id })));
      await writeAudit(tx, {
        ...auditContext(req),
        action: 'update',
        entity: 'project_budgets',
        entityId: id,
        before: before.map((b) => ({ head: b.head, amountPaise: b.amountPaise })),
        after: { lines: kept, ...source, splitBps: split },
      });
    });
    const [row] = await budgetVsActual(app.db, { projectId: id, to: todayIst() });
    return { ...row, notInBudget };
  });
}
