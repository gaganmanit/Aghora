import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { dashboardDesignSchema, dateSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { userPreferences } from '../db/schema/analytics.js';
import { getSetting, setSetting } from '../masters/settings.js';
import { dashboardSummary } from './summary.js';
import { supplierReview } from './supplierReview.js';

/** Today's date in India (IST, UTC+5:30) as YYYY-MM-DD. */
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

const summaryQuery = z.object({ date: dateSchema.optional() }).strict();

const DESIGN_KEY = 'dashboard.design';

async function designState(app: FastifyInstance, userId: string) {
  const [pref] = await app.db
    .select({ value: userPreferences.value })
    .from(userPreferences)
    .where(and(eq(userPreferences.userId, userId), eq(userPreferences.key, DESIGN_KEY)));
  const companyDefault = (await getSetting<string>(app.db, 'dashboard.default_design').catch(() => 'classic')) ?? 'classic';
  const userDesign = typeof pref?.value === 'string' ? pref.value : null;
  return { userDesign, companyDefault, effective: userDesign ?? companyDefault };
}

/**
 * Read-only dashboard figures for office roles (permission reports.view), and the dashboard
 * design choice: each user's own (any signed-in user) and the company default (owner).
 * Design ids are the web app's design registry ids; the API stores them as given.
 */
export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  const guard = { preHandler: [app.authenticate, requirePermission('reports.view')] };

  app.get('/api/dashboard/summary', guard, async (req) => {
    const q = summaryQuery.parse(req.query);
    return dashboardSummary(app.db, q.date ?? todayIst(), req.user);
  });

  app.get('/api/dashboard/supplier-review', guard, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    z.object({}).strict().parse(req.query);
    const asOf = todayIst();
    return app.db.transaction(tx => supplierReview(tx, asOf), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.get('/api/dashboard/design', { preHandler: app.authenticate }, async (req) => designState(app, req.user.id));

  /** The signed-in user's own design; `designId: null` goes back to the company default. */
  app.put('/api/dashboard/design', { preHandler: app.authenticate }, async (req) => {
    const body = z.union([dashboardDesignSchema, z.object({ designId: z.null() }).strict()]).parse(req.body);
    await app.db.transaction(async (tx) => {
      if (body.designId === null) {
        await tx.delete(userPreferences).where(and(eq(userPreferences.userId, req.user.id), eq(userPreferences.key, DESIGN_KEY)));
      } else {
        await tx
          .insert(userPreferences)
          .values({ userId: req.user.id, key: DESIGN_KEY, value: body.designId })
          .onConflictDoUpdate({ target: [userPreferences.userId, userPreferences.key], set: { value: body.designId, updatedAt: new Date() } });
      }
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'user_preferences', entityId: `${req.user.id}:${DESIGN_KEY}`, after: { designId: body.designId } });
    });
    return designState(app, req.user.id);
  });

  /** The design everyone sees unless they chose their own (owner). */
  app.put('/api/dashboard/design/default', { preHandler: [app.authenticate, requirePermission('settings.write')] }, async (req) => {
    const { designId } = dashboardDesignSchema.parse(req.body);
    await app.db.transaction(async (tx) => {
      const before = await getSetting<string>(tx, 'dashboard.default_design').catch(() => null);
      await setSetting(tx, 'dashboard.default_design', designId);
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'settings', entityId: 'dashboard.default_design', before: { value: before }, after: { value: designId } });
    });
    return designState(app, req.user.id);
  });
}
