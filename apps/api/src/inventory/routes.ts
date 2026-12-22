import type { FastifyInstance } from 'fastify';
import { assetRoutes } from './assets.js';
import { stockAuditRoutes } from './audits.js';
import { hireRoutes } from './hires.js';
import { reconciliationRoutes } from './reconciliation.js';
import { sitePeopleRoutes } from './people.js';
import { recoveryRoutes } from './recoveries.js';
import { inventorySummaryRoutes } from './summary.js';
import { stockTransferRoutes } from './transfers.js';
import { wastageRoutes } from './wastage.js';

/** Inventory depth (M7): physical audits, transfers, wastage and recoveries, reconciliation, site assets, KPIs. */
export async function inventoryRoutes(app: FastifyInstance): Promise<void> {
  await app.register(stockAuditRoutes);
  await app.register(stockTransferRoutes);
  await app.register(recoveryRoutes);
  await app.register(wastageRoutes);
  await app.register(reconciliationRoutes);
  await app.register(assetRoutes);
  await app.register(inventorySummaryRoutes);
  await app.register(sitePeopleRoutes);
  await app.register(hireRoutes);
}
