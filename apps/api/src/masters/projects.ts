import type { FastifyInstance } from 'fastify';
import { inArray } from 'drizzle-orm';
import { projects } from '../db/schema/masters.js';

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  /** All projects, or only the assigned ones for a supervisor. */
  app.get('/api/projects', { preHandler: app.authenticate }, async (req) => {
    const { role, projectIds } = req.user;
    if (role === 'supervisor' && projectIds.length === 0) return [];
    return app.db
      .select()
      .from(projects)
      .where(role === 'supervisor' ? inArray(projects.id, projectIds) : undefined)
      .orderBy(projects.code);
  });
}
