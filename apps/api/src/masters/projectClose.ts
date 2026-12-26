import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, projectCloseSchema } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { openHires } from '../inventory/hires.js';
import { retentionHeld } from '../contracts/retentionDue.js';
import { stockBalances } from '../procurement/stock.js';
import { cashHeld } from '../site/siteCash.js';
import { unpaidWageSheets } from '../labour/wages.js';

/** One thing still open at a project, linked to the screen where it is dealt with. */
export interface ProjectOpenItem {
  key: string;
  label: string;
  count: number;
  amountPaise?: number;
  link: string;
}

const idParams = z.object({ id: z.string().uuid() });

/**
 * Pass 10, 3.6 (R1): what is still open at a project before it is closed. Stock on hand, site
 * cash, open purchase and work orders, hires still on, wage sheets posted and not paid,
 * retention held, open snags and DLP tickets, and a defect repair period still running (costs
 * are still booked then). Empty when the project can close.
 */
export async function projectCloseCheck(db: DbOrTx, projectId: string, today: string = todayIst()): Promise<ProjectOpenItem[]> {
  const items: ProjectOpenItem[] = [];
  const add = (item: ProjectOpenItem) => {
    if (item.count > 0) items.push(item);
  };

  const stock = (await stockBalances(db, { projectId })).filter((r) => r.qty !== '0' && Number(r.qty) !== 0);
  add({ key: 'stock', label: 'Stock on hand', count: stock.length, amountPaise: stock.reduce((s, r) => s + r.valuePaise, 0), link: '/stock' });

  const cash = await cashHeld(db, projectId);
  if (cash !== 0) add({ key: 'site_cash', label: 'Site cash', count: 1, amountPaise: cash, link: '/site-cash' });

  const counts = await db.execute<{ pos: number; wos: number; snags: number; dlp: number; running: number }>(sql`
    select
      (select count(*)::int from purchase_orders where project_id = ${projectId} and status = 'posted' and receipt_status in ('open', 'partial')) as pos,
      (select count(*)::int from work_orders where project_id = ${projectId} and status = 'posted' and work_status = 'open') as wos,
      (select count(*)::int from snags where project_id = ${projectId} and status in ('open', 'fixed')) as snags,
      (select count(*)::int from dlp_tickets where project_id = ${projectId} and status in ('open', 'fixed')) as dlp,
      (select count(*)::int from handovers where project_id = ${projectId} and status = 'posted' and dlp_ends_on >= ${today}) as running`);
  const c = counts.rows[0]!;
  add({ key: 'purchase_orders', label: 'Open purchase orders', count: Number(c.pos), link: '/purchase-orders' });
  add({ key: 'work_orders', label: 'Open work orders', count: Number(c.wos), link: '/work-orders' });

  add({ key: 'hires', label: 'Hired equipment still on', count: (await openHires(db, projectId, today)).length, link: '/assets/hired' });

  const unpaid = await unpaidWageSheets(db, { projectId });
  add({ key: 'wage_sheets', label: 'Wage sheets not paid', count: unpaid.length, amountPaise: unpaid.reduce((s, r) => s + r.totalPaise, 0), link: '/labour/wage-sheets' });

  const retention = (await retentionHeld(db, today)).filter((r) => r.projectId === projectId);
  add({ key: 'retention', label: 'Retention held', count: retention.length, amountPaise: retention.reduce((s, r) => s + r.heldPaise, 0), link: '/retention-held' });

  add({ key: 'snags', label: 'Open snags', count: Number(c.snags), link: '/snags' });
  add({ key: 'dlp_tickets', label: 'Open defect tickets', count: Number(c.dlp), link: '/handover/tickets' });
  add({ key: 'dlp_running', label: 'Defect repair period running', count: Number(c.running), link: '/handover' });
  return items;
}

export async function projectCloseRoutes(app: FastifyInstance): Promise<void> {
  /** GET /api/projects/:id/close-check → { items } (office). */
  app.get('/api/projects/:id/close-check', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [p] = await app.db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!p) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
    return { items: await projectCloseCheck(app.db, id) };
  });

  /**
   * POST /api/projects/:id/close { reason? }: closes when nothing is open. Otherwise 409
   * PROJECT_HAS_OPEN_ITEMS with the list, unless the owner gives a reason of 10 to 300
   * characters (the manager may not). The close, what was open and the reason are audited.
   */
  app.post('/api/projects/:id/close', { preHandler: [app.authenticate, requirePermission('masters.write')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = projectCloseSchema.parse(req.body ?? {});
    const result = await app.db.transaction(async (tx): Promise<{ project?: typeof projects.$inferSelect; open?: ProjectOpenItem[] }> => {
      const [before] = await tx.select().from(projects).where(eq(projects.id, id)).for('update');
      if (!before) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
      if (before.status === 'closed') return { project: before };
      const open = await projectCloseCheck(tx, id);
      const reason = body.reason ?? null;
      const overrides = req.user.role === 'owner' && reason !== null && reason.length >= 10;
      if (open.length > 0 && !overrides) return { open };
      const [after] = await tx.update(projects).set({ status: 'closed' }).where(eq(projects.id, id)).returning();
      await writeAudit(tx, {
        ...auditContext(req),
        action: 'close',
        entity: 'projects',
        entityId: id,
        before: { status: before.status },
        after: { status: 'closed', ...(open.length > 0 ? { reason, openItems: open } : {}) },
      });
      return { project: after! };
    });
    if (result.open) {
      return reply.status(409).send({ code: 'PROJECT_HAS_OPEN_ITEMS', message: ERROR_MESSAGES.PROJECT_HAS_OPEN_ITEMS(result.open.length), items: result.open });
    }
    return result.project;
  });
}
