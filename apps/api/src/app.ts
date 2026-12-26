import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { registerErrorHandler } from './errors.js';
import { createMailer, type Mailer } from './mail.js';
import { registerGuard } from './auth/guard.js';
import { authRoutes } from './auth/routes.js';
import { userRoutes } from './masters/users.js';
import { projectRoutes } from './masters/projects.js';
import { partyRoutes } from './masters/parties.js';
import { settingRoutes } from './masters/settings.js';
import { accountRoutes } from './accounting/accounts.js';
import { periodRoutes } from './accounting/periods.js';
import { approvalRoutes } from './approvals/workflow.js';
import { voucherRoutes } from './vouchers/routes.js';
import { fileRoutes } from './files/routes.js';
import { billRoutes } from './bills/routes.js';
import { labourRoutes } from './labour/routes.js';
import { reportRoutes } from './reports/routes.js';
import { dashboardRoutes } from './dashboard/routes.js';
import { itemRoutes } from './procurement/items.js';
import { vendorRoutes } from './procurement/vendors.js';
import { indentRoutes } from './procurement/indents.js';
import { purchaseOrderRoutes } from './procurement/purchase-orders.js';
import { grnRoutes } from './procurement/grns.js';
import { stockRoutes } from './procurement/stock.js';
import { contractRoutes } from './contracts/routes.js';
import { siteRoutes } from './site/routes.js';
import { inventoryRoutes } from './inventory/routes.js';
import { qualityRoutes } from './quality/routes.js';
import { salesRoutes } from './sales/routes.js';
import { jvRoutes } from './jv/routes.js';
import { notificationRoutes } from './alerts/notifications.js';
import { escalationRoutes } from './alerts/escalations.js';
import { gstRoutes } from './gst/routes.js';
import { bankRoutes } from './bank/routes.js';
import { dmsRoutes } from './dms/routes.js';
import { analyticsRoutes } from './analytics/routes.js';
import { openingRoutes } from './opening/routes.js';
import { companyTaxSettingRoutes } from './accounting/companyTaxSettings.js';
import { openingStockRoutes } from './inventory/openingStock.js';
import { adminRoutes } from './admin/routes.js';
import { auditRoutes } from './audit/routes.js';
import { searchRoutes } from './search/routes.js';
import { worksRoutes } from './works/routes.js';
import { worksBillRoutes } from './works/billRoutes.js';
import { projectCodeRoutes } from './sales/projectCode.js';
import { worksGroup3Routes } from './works/group3Routes.js';
import { worksGroup4Routes } from './works/group4Routes.js';
import { ownSpendRoutes } from './site/ownSpends.js';
import { siteLevelRoutes } from './procurement/siteLevels.js';
import { hireMeterRoutes } from './inventory/hireMeter.js';
import { curingRoutes } from './quality/curing.js';

export async function buildApp(opts: { db: Db; config: Config; mailer?: Mailer }): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.config.LOG_LEVEL ? { level: opts.config.LOG_LEVEL } : false,
    trustProxy: opts.config.TRUST_PROXY ?? false,
  });
  app.decorate('db', opts.db);
  app.decorate('config', opts.config);
  app.decorate('mailer', opts.mailer ?? createMailer(opts.config));
  registerErrorHandler(app);
  registerGuard(app);

  // Polled by the container healthcheck every few seconds: keep it out of the request log.
  app.get('/api/health', { logLevel: 'warn' }, async () => {
    await opts.db.execute(sql`select 1`);
    return { ok: true, db: true };
  });

  await app.register(authRoutes);
  await app.register(userRoutes);
  await app.register(projectRoutes);
  await app.register(partyRoutes);
  await app.register(settingRoutes);
  await app.register(accountRoutes);
  await app.register(periodRoutes);
  await app.register(voucherRoutes);
  await app.register(billRoutes);
  await app.register(labourRoutes);
  await app.register(reportRoutes);
  await app.register(dashboardRoutes);
  await app.register(itemRoutes);
  await app.register(vendorRoutes);
  await app.register(indentRoutes);
  await app.register(purchaseOrderRoutes);
  await app.register(grnRoutes);
  await app.register(stockRoutes);
  await app.register(contractRoutes);
  await app.register(siteRoutes);
  await app.register(inventoryRoutes);
  await app.register(qualityRoutes);
  await app.register(salesRoutes);
  await app.register(jvRoutes);
  await app.register(approvalRoutes);
  await app.register(fileRoutes, {});
  await app.register(notificationRoutes);
  await app.register(escalationRoutes);
  await app.register(gstRoutes);
  await app.register(bankRoutes);
  await app.register(dmsRoutes, {});
  await app.register(analyticsRoutes);
  await app.register(openingRoutes);
  await app.register(companyTaxSettingRoutes);
  await app.register(openingStockRoutes);
  await app.register(adminRoutes);
  await app.register(auditRoutes);
  await app.register(searchRoutes);
  await app.register(worksRoutes);
  await app.register(worksBillRoutes);
  await app.register(projectCodeRoutes);
  await app.register(worksGroup3Routes);
  await app.register(worksGroup4Routes);
  // Pass 13, Group 1.
  await app.register(ownSpendRoutes);
  await app.register(siteLevelRoutes);
  await app.register(hireMeterRoutes);
  await app.register(curingRoutes);

  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
    /** Null when the SMTP_* settings are not set. */
    mailer: Mailer | null;
  }
}
