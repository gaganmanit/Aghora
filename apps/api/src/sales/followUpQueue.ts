import type { FastifyInstance } from 'fastify';
import { and, asc, eq, lt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { todayIst } from '../approvals/workflow.js';
import { users } from '../db/schema/identity.js';
import { leadFollowUps as tasks, leads } from '../db/schema/sales.js';
import { officeOnly } from './common.js';

const filters = z
  .object({
    scope: z.enum(['team', 'mine']).default('team'),
    due: z.enum(['all', 'overdue', 'today']).default('all'),
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  })
  .strict();
const pageSize = 6;

/** Count all due tasks before paging. A task may belong to someone other than the lead owner. */
export async function followUpQueueRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/sales/follow-up-queue', { preHandler: officeOnly(app) }, async (req) => {
    const { scope, due, page: requested } = filters.parse(req.query);
    const asOf = todayIst();
    const overdue = lt(tasks.dueDate, asOf);
    const today = eq(tasks.dueDate, asOf);
    const selected = due === 'today' ? today : due === 'overdue' ? overdue : lte(tasks.dueDate, asOf);
    const scopeFilter = and(
      eq(tasks.status, 'open'),
      lte(tasks.dueDate, asOf),
      scope === 'mine' ? eq(tasks.assignedTo, req.user.id) : undefined,
    );
    return app.db.transaction(
      async (tx) => {
        const [counts] = await tx
          .select({
            overdue: sql<number>`count(*) filter (where ${overdue})::int`,
            dueToday: sql<number>`count(*) filter (where ${today})::int`,
            leadCount: sql<number>`count(distinct ${tasks.leadId}) filter (where ${selected})::int`,
          })
          .from(tasks)
          .where(scopeFilter);
        const total = (due === 'today' ? 0 : counts!.overdue) + (due === 'overdue' ? 0 : counts!.dueToday);
        const page = Math.min(requested, Math.max(1, Math.ceil(total / pageSize)));
        const rows = await tx
          .select({
            id: tasks.id,
            leadId: tasks.leadId,
            leadNo: leads.leadNo,
            leadName: leads.name,
            stage: leads.stage,
            dueDate: tasks.dueDate,
            purpose: tasks.purpose,
            assignedName: users.name,
          })
          .from(tasks)
          .innerJoin(leads, eq(leads.id, tasks.leadId))
          .leftJoin(users, eq(users.id, tasks.assignedTo))
          .where(and(scopeFilter, selected))
          .orderBy(asc(tasks.dueDate), asc(tasks.createdAt), asc(tasks.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize);
        return { asOf, ...counts, total, page, pageSize, rows };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  });
}
