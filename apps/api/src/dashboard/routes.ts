import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { dashboardDesignSchema, dashboardRoleDefaultSchema, dateSchema, designServesRole, ERROR_MESSAGES, JOB_STATUSES, TRADES, type DashboardRoleDefaults, type Role } from '@aghora/shared';
import { DomainError } from '../errors.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { userPreferences } from '../db/schema/analytics.js';
import { getSetting, setSetting } from '../masters/settings.js';
import { dashboardSummary } from './summary.js';
import { supplierReview } from './supplierReview.js';
import { collections } from './collections.js';
import { handoverReadiness } from './handoverReadiness.js';
import { worksJobsBoard } from './worksJobs.js';
import { assertOptional, gettingStarted, NOT_NEEDED_KEY, notNeededSchema, setupRunning, type NotNeeded } from './gettingStarted.js';

/** Today's date in India (IST, UTC+5:30) as YYYY-MM-DD. */
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

const summaryQuery = z.object({ date: dateSchema.optional() }).strict();

const DESIGN_KEY = 'dashboard.design';

const ROLE_DEFAULTS_KEY = 'dashboard.role_defaults';

const notForRole = (designId: string, role: Role) => new DomainError('DESIGN_NOT_FOR_ROLE', 422, ERROR_MESSAGES.DESIGN_NOT_FOR_ROLE(designId, role));

/**
 * The user's design: their own choice, else their role's default (Pass 9, 4.8), else the company
 * default when their role may use it, else Classic. A choice the role cannot use is passed over,
 * so a supervisor never lands on an office design.
 */
async function designState(app: FastifyInstance, user: { id: string; role: Role }) {
  const [pref] = await app.db
    .select({ value: userPreferences.value })
    .from(userPreferences)
    .where(and(eq(userPreferences.userId, user.id), eq(userPreferences.key, DESIGN_KEY)));
  const companyDefault = (await getSetting<string>(app.db, 'dashboard.default_design').catch(() => 'classic')) ?? 'classic';
  const roleDefaults = (await getSetting<DashboardRoleDefaults>(app.db, ROLE_DEFAULTS_KEY).catch(() => null)) ?? {};
  const userDesign = typeof pref?.value === 'string' ? pref.value : null;
  // Pass 11, 4.13: until a posted voucher names a project, a user who has not chosen starts on Getting started.
  const running = await setupRunning(app.db).catch(() => false);
  const effective =
    (!userDesign && running ? 'getting-started' : null) ??
    [userDesign, roleDefaults[user.role], companyDefault].find((d): d is string => !!d && designServesRole(d, user.role)) ??
    'classic';
  return { userDesign, companyDefault, effective, setupRunning: running };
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

  /** Pass 9, 4.9: design 9 "Collections" (owner, manager, accountant; supervisors 403). */
  app.get('/api/dashboard/collections', guard, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const q = z.object({ projectId: z.string().uuid().optional() }).strict().parse(req.query);
    return app.db.transaction((tx) => collections(tx, { projectId: q.projectId, today: todayIst(), role: req.user.role }), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  /** Pass 10, 4.11: design 10 "Handover readiness" (owner, manager, accountant; supervisors 403). */
  app.get('/api/dashboard/handover-readiness', guard, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const q = z.object({ projectId: z.string().uuid().optional() }).strict().parse(req.query);
    return app.db.transaction((tx) => handoverReadiness(tx, { projectId: q.projectId, today: todayIst(), user: req.user }), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  /** Pass 11, 4.13: design 11 "Getting started", for every role (a supervisor sees only his first day). */
  app.get('/api/dashboard/getting-started', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    z.object({}).strict().parse(req.query);
    return app.db.transaction((tx) => gettingStarted(tx, req.user, todayIst()), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  /** Pass 12, 4.9: design 12 "Works jobs", for every role (a supervisor gets his jobs, with no money). */
  app.get('/api/dashboard/works-jobs', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const q = z
      .object({ status: z.enum([...JOB_STATUSES, 'all']).optional(), trade: z.enum(TRADES).optional(), supervisorId: z.string().uuid().optional(), q: z.string().trim().max(100).optional() })
      .strict()
      .parse(req.query);
    return app.db.transaction((tx) => worksJobsBoard(tx, req.user, todayIst(), q), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  /** The owner marks an optional step not needed, with a reason (or takes the mark off with `reason: null`). */
  app.put('/api/dashboard/getting-started/not-needed', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const body = notNeededSchema.parse(req.body);
    assertOptional(body.step);
    const step = body.step;
    await app.db.transaction(async (tx) => {
      const before = (await getSetting<NotNeeded>(tx, NOT_NEEDED_KEY).catch(() => null)) ?? {};
      const after: NotNeeded = { ...before };
      if (body.reason === null) delete after[step];
      else after[step] = { by: req.user.id, at: new Date().toISOString(), reason: body.reason };
      await setSetting(tx, NOT_NEEDED_KEY, after);
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'settings', entityId: NOT_NEEDED_KEY, before: { value: before }, after: { value: after } });
    });
    return app.db.transaction((tx) => gettingStarted(tx, req.user, todayIst()), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.get('/api/dashboard/design', { preHandler: app.authenticate }, async (req) => designState(app, req.user));

  /** The signed-in user's own design; `designId: null` goes back to the company default. */
  app.put('/api/dashboard/design', { preHandler: app.authenticate }, async (req) => {
    const body = z.union([dashboardDesignSchema, z.object({ designId: z.null() }).strict()]).parse(req.body);
    if (body.designId !== null && !designServesRole(body.designId, req.user.role)) throw notForRole(body.designId, req.user.role);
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
    return designState(app, req.user);
  });

  /** The design everyone sees unless they chose their own (owner). */
  app.put('/api/dashboard/design/default', { preHandler: [app.authenticate, requirePermission('settings.write')] }, async (req) => {
    const { designId } = dashboardDesignSchema.parse(req.body);
    await app.db.transaction(async (tx) => {
      const before = await getSetting<string>(tx, 'dashboard.default_design').catch(() => null);
      await setSetting(tx, 'dashboard.default_design', designId);
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'settings', entityId: 'dashboard.default_design', before: { value: before }, after: { value: designId } });
    });
    return designState(app, req.user);
  });

  /** Pass 9, 4.8: the design a role starts on, for people of that role who have not chosen (owner). */
  app.put('/api/dashboard/design/role-default', { preHandler: [app.authenticate, requirePermission('settings.write')] }, async (req) => {
    const { role, designId } = dashboardRoleDefaultSchema.parse(req.body);
    if (designId !== null && !designServesRole(designId, role)) throw notForRole(designId, role);
    await app.db.transaction(async (tx) => {
      const before = (await getSetting<DashboardRoleDefaults>(tx, ROLE_DEFAULTS_KEY).catch(() => null)) ?? {};
      const after: DashboardRoleDefaults = { ...before };
      if (designId === null) delete after[role];
      else after[role] = designId;
      await setSetting(tx, ROLE_DEFAULTS_KEY, after);
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'settings', entityId: ROLE_DEFAULTS_KEY, before: { value: before }, after: { value: after } });
    });
    return designState(app, req.user);
  });
}
