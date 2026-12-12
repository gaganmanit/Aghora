import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { assertProjectAccess } from '../auth/guard.js';
import { users, userProjects } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';

const peopleQuery = z.object({ projectId: z.string().uuid().optional() });

/**
 * Pick lists for site forms, which supervisors fill in too (they cannot read the party master
 * or the user list): active contractors by name and trade, and the people a tool or a snag
 * can be given to (owners and managers, plus those on the project), by name and role only;
 * and every active site by code and name, to send material to.
 */
export async function sitePeopleRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/site/contractors', { preHandler: app.authenticate }, async () =>
    app.db
      .select({ id: parties.id, name: parties.name, trade: parties.trade })
      .from(parties)
      .where(and(eq(parties.type, 'contractor'), eq(parties.active, true)))
      .orderBy(asc(parties.name)),
  );

  app.get('/api/site/sites', { preHandler: app.authenticate }, async () =>
    app.db.select({ id: projects.id, code: projects.code, name: projects.name }).from(projects).where(eq(projects.status, 'active')).orderBy(asc(projects.code)),
  );

  app.get('/api/site/people', { preHandler: app.authenticate }, async (req) => {
    const q = peopleQuery.parse(req.query);
    if (q.projectId) assertProjectAccess(req.user, q.projectId);
    const onProject = q.projectId
      ? app.db.select({ id: userProjects.userId }).from(userProjects).where(eq(userProjects.projectId, q.projectId))
      : undefined;
    return app.db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(and(eq(users.active, true), onProject ? or(inArray(users.role, ['owner', 'manager']), inArray(users.id, onProject)) : undefined))
      .orderBy(asc(users.name));
  });
}
