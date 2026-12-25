import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { formatINR, SITE_IMPREST_ACCOUNT, type ProjectSetup, type ProjectSetupStep } from '@aghora/shared';
import { assertProjectAccess, type AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { projectBudgets } from '../db/schema/analytics.js';
import { users, userProjects } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { notFound, officeOnly } from './common.js';
import { signedAgreementDetails } from './signedAgreement.js';

/**
 * Pass 11, 2.4: what a project still needs after a quotation is converted: a supervisor, the site's
 * location, a budget, the signed agreement (turnkey only) and the first site float. Each step is
 * read from the records, never ticked. A supervisor sees only the steps that name no money.
 */
export async function projectSetup(db: DbOrTx, projectId: string, user: AuthUser): Promise<ProjectSetup> {
  const [p] = await db.select({ id: projects.id, type: projects.type, geofenceLat: projects.geofenceLat }).from(projects).where(eq(projects.id, projectId));
  if (!p) throw notFound('Project');
  const supervisors = await db
    .select({ name: users.name })
    .from(userProjects)
    .innerJoin(users, eq(users.id, userProjects.userId))
    .where(and(eq(userProjects.projectId, projectId), eq(users.role, 'supervisor'), eq(users.active, true)))
    .orderBy(users.name);
  const steps: ProjectSetupStep[] = [
    {
      key: 'supervisor',
      label: 'Assign a site supervisor',
      done: supervisors.length > 0,
      detail: supervisors.length > 0 ? `Site supervisor: ${supervisors.map((s) => s.name).join(', ')}` : null,
      link: '/users',
      money: false,
    },
    {
      key: 'location',
      label: "Set the site's location",
      done: p.geofenceLat !== null,
      detail: p.geofenceLat !== null ? 'Attendance is checked against it' : 'Set it at the site, from a phone',
      link: '/masters',
      money: false,
    },
  ];
  if (user.role !== 'supervisor') {
    const [budget] = await db
      .select({ total: sql<number>`coalesce(sum(${projectBudgets.amountPaise}), 0)::bigint`.mapWith(Number) })
      .from(projectBudgets)
      .where(and(eq(projectBudgets.projectId, projectId), gt(projectBudgets.amountPaise, 0)));
    steps.push({ key: 'budget', label: 'Set the budget', done: (budget?.total ?? 0) > 0, detail: budget?.total ? `Budget ${formatINR(budget.total)}` : null, link: '/analytics', money: true });
    if (p.type !== 'development') {
      const turnkey = await db
        .select({ id: bookings.id, bookingNo: bookings.bookingNo, quotationId: bookings.quotationId })
        .from(bookings)
        .where(and(eq(bookings.projectId, projectId), eq(bookings.kind, 'turnkey'), ne(bookings.stage, 'cancelled')))
        .orderBy(desc(bookings.createdAt));
      let signed: { bookingNo: string } | null = null;
      for (const b of turnkey) {
        if (b.quotationId && (await signedAgreementDetails(db, b.id, b.quotationId)).signedAgreement) {
          signed = b;
          break;
        }
      }
      steps.push({
        key: 'signed_agreement',
        label: 'File the signed agreement',
        done: !!signed,
        detail: signed ? `Signed copy filed on ${signed.bookingNo}` : null,
        link: turnkey[0] ? `/bookings/${turnkey[0].id}` : '/bookings',
        money: true,
      });
    }
    // A posted debit to site cash for the project, on an entry that is neither a reversal nor reversed.
    const [float] = await db.execute<{ found: boolean }>(sql`
      select exists (
        select 1 from journal_lines l
        join journal_entries e on e.id = l.entry_id
        join accounts a on a.id = l.account_id
        where a.system_key = ${SITE_IMPREST_ACCOUNT} and l.project_id = ${projectId} and l.debit_paise > 0
          and e.reversal_of is null
          and not exists (select 1 from journal_entries r where r.reversal_of = e.id)
      ) as found`).then((r) => r.rows);
    steps.push({ key: 'site_float', label: 'Give the site its first cash', done: !!float?.found, detail: null, link: '/site-cash', money: true });
  }
  return { steps, done: steps.filter((s) => s.done).length, total: steps.length };
}

/** Each active project's "Set up: x of y", for the projects list (office). */
export async function projectSetupSummary(db: DbOrTx, user: AuthUser): Promise<Array<{ projectId: string; done: number; total: number }>> {
  const active = await db.select({ id: projects.id }).from(projects).where(eq(projects.status, 'active'));
  const out: Array<{ projectId: string; done: number; total: number }> = [];
  for (const p of active) {
    const s = await projectSetup(db, p.id, user);
    out.push({ projectId: p.id, done: s.done, total: s.total });
  }
  return out;
}

/** GET /api/projects/:id/setup: the office sees every step; a supervisor on the site sees the steps without money. */
export async function projectSetupRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/project-setup', { preHandler: officeOnly(app) }, async (req) => projectSetupSummary(app.db, req.user));

  app.get('/api/projects/:id/setup', { preHandler: [app.authenticate] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    assertProjectAccess(req.user, id);
    return projectSetup(app.db, id, req.user);
  });
}
