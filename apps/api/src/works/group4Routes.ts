import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { copyJobMeasurementSchema, JOB_STATUSES, TRADES, woFromJobSchema } from '@aghora/shared';
import { requirePermission, requireRole } from '../auth/guard.js';
import { withPeople } from '../approvals/workflow.js';
import { actorAndAudit } from '../sales/common.js';
import { payBillsRoutes } from '../contracts/payBills.js';
import { officeOnly } from '../sales/common.js';
import { jobMoney } from './jobMoney.js';
import { worksJobs } from './list.js';
import { copyableJobMeasurements, copyJobMeasurement, workOrderFromJob } from './workOrderFromJob.js';

const idParams = z.object({ id: z.string().uuid() });

/**
 * Pass 12, Group 4: cost and profit per line. A work order from the job's lines and the client's
 * measurement copied into the contractor's book (4.2); later items add the job's money, the jobs list
 * and the budget here.
 */
export async function worksGroup4Routes(app: FastifyInstance): Promise<void> {
  // --- 4.4: one payment for a party's bills on several jobs ------------------------------------
  await payBillsRoutes(app);

  // --- 4.2: a work order from the job's lines (owner and manager: it shows our cost) ------------

  app.post('/api/bookings/:id/work-order', { preHandler: [app.authenticate, requireRole('owner', 'manager'), requirePermission('contracts.manage')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = woFromJobSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const wo = await app.db.transaction((tx) => workOrderFromJob(tx, id, body, actor, audit));
    return reply.status(201).send(await withPeople(app.db, wo));
  });

  /** The verified client measurements this order can copy (the office). */
  const copiers = [app.authenticate, requireRole('owner', 'manager'), requirePermission('mb.record')];

  app.get('/api/work-orders/:id/job-measurements', { preHandler: copiers }, async (req) => copyableJobMeasurements(app.db, idParams.parse(req.params).id));

  app.post('/api/work-orders/:id/copy-job-measurement', { preHandler: copiers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { jobMeasurementId } = copyJobMeasurementSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const out = await app.db.transaction((tx) => copyJobMeasurement(tx, id, jobMeasurementId, req.user, audit));
    return reply.status(201).send(out);
  });

  // --- 4.7: one job's money, by line and trade (owner, manager, accountant; a supervisor gets 403) ---

  app.get('/api/bookings/:id/money', { preHandler: officeOnly(app) }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return app.db.transaction((tx) => jobMoney(tx, req.user, id), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  // --- 4.8: the list of trade works jobs, by status (office roles) -------------------------------

  const worksJobsQuery = z.object({
    status: z.enum([...JOB_STATUSES, 'all']).optional(),
    trade: z.enum(TRADES).optional(),
    supervisorId: z.string().uuid().optional(),
    q: z.string().trim().max(100).optional(),
  });
  app.get('/api/works-jobs', { preHandler: officeOnly(app) }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const f = worksJobsQuery.parse(req.query);
    return app.db.transaction((tx) => worksJobs(tx, req.user, f), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });
}
