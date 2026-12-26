import type { FastifyInstance } from 'fastify';
import { advancePayRoutes } from './advancePay.js';
import { beforeErpRoutes } from './beforeErp.js';
import { cessRoutes } from './cess.js';
import { contractorRoutes } from './contractors.js';
import { contractorShareRoutes } from './contractorShare.js';
import { finalAccountRoutes } from './finalAccount.js';
import { measurementRoutes } from './measurements.js';
import { raBillRoutes } from './ra-bills.js';
import { rateCardRoutes } from './rate-cards.js';
import { retentionDueRoutes } from './retentionDue.js';
// Pass 10, 3.4: registers the retention_due escalation source.
import './retentionEscalation.js';
import { contractSummaryRoutes } from './summary.js';
import { variationRoutes } from './variations.js';
import { workOrderRoutes } from './work-orders.js';

/** Contractors (M8): contractors, norms and rate cards, work orders, measurement book, RA bills, KPIs. */
export async function contractRoutes(app: FastifyInstance): Promise<void> {
  await app.register(contractorRoutes);
  await app.register(rateCardRoutes);
  await app.register(contractSummaryRoutes);
  await app.register(raBillRoutes);
  await app.register(workOrderRoutes);
  await app.register(measurementRoutes);
  await app.register(variationRoutes);
  await app.register(retentionDueRoutes);
  await app.register(contractorShareRoutes);
  await app.register(advancePayRoutes);
  await app.register(cessRoutes);
  await app.register(finalAccountRoutes);
  await app.register(beforeErpRoutes);
}
