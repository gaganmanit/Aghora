import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dateSchema } from '@aghora/shared';
import { requirePermission } from '../auth/guard.js';
import { dashboardSummary } from './summary.js';

/** Today's date in India (IST, UTC+5:30) as YYYY-MM-DD. */
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

const summaryQuery = z.object({ date: dateSchema.optional() }).strict();

/** Read-only dashboard figures for office roles (permission reports.view). */
export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  const guard = { preHandler: [app.authenticate, requirePermission('reports.view')] };

  app.get('/api/dashboard/summary', guard, async (req) => {
    const q = summaryQuery.parse(req.query);
    return dashboardSummary(app.db, q.date ?? todayIst(), req.user);
  });
}
