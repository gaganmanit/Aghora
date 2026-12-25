import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { marginBps } from '@aghora/shared';
import { officeOnly } from '../sales/common.js';
import { seesCost } from '../sales/tiers.js';
import { jobLinesOf, worksBooking } from './jobLines.js';

const idParams = z.object({ id: z.string().uuid() });

/**
 * Pass 12, Group 1: the job's lines (1.1). Later items add the measurement book, the Job screen and
 * the daily report's lines here; later groups add their own route files in works/.
 */
export async function worksRoutes(app: FastifyInstance): Promise<void> {
  /** The office reads the job's lines; our cost and each line's margin only for owners and managers. A supervisor reads the scope (1.6). */
  app.get('/api/bookings/:id/job-lines', { preHandler: officeOnly(app) }, async (req) => {
    const { id } = idParams.parse(req.params);
    await worksBooking(app.db, id);
    const lines = await jobLinesOf(app.db, id);
    if (seesCost(req.user.role)) return lines.map((l) => ({ ...l, marginBps: marginBps(l.ratePaise, l.costRatePaise) }));
    return lines.map(({ costRatePaise: _cost, ...l }) => l);
  });
}
