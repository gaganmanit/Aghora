import type { FastifyInstance } from 'fastify';
import { dprRoutes } from './dpr.js';
import { dprSummaryRoutes } from './summary.js';
import { taskRoutes } from './tasks.js';
import { progressUpdateRoutes } from './progressUpdate.js';
import { siteCashRoutes } from './siteCash.js';
import { siteFloatRoutes } from './siteFloat.js';
import { cashCountRoutes } from './cashCount.js';
import { stagePlanRoutes } from './stagePlan.js';

/** Site work: project tasks and attendance day records, daily progress reports and their summary. */
export async function siteRoutes(app: FastifyInstance): Promise<void> {
  await app.register(taskRoutes);
  // The summary registers before /api/dpr/:id so "summary" is never read as an id.
  await app.register(dprSummaryRoutes);
  await app.register(dprRoutes);
  await app.register(progressUpdateRoutes);
  await app.register(siteCashRoutes);
  // Pass 11, 3.7: the office gives a site its float.
  await app.register(siteFloatRoutes);
  await app.register(cashCountRoutes);
  await app.register(stagePlanRoutes);
}
