import type { FastifyInstance } from 'fastify';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { geofenceRule, projectCreateSchema, projectPatchSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError, isUniqueViolation } from '../errors.js';

const idParams = z.object({ id: z.string().uuid() });
const notFound = () => new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');

async function assertClient(db: DbOrTx, partyId: string | null | undefined): Promise<void> {
  if (!partyId) return;
  const [row] = await db
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.id, partyId), eq(parties.type, 'client')));
  if (!row) throw new DomainError('UNKNOWN_CLIENT', 400, 'Client party does not exist');
}

function codeTaken(err: unknown): unknown {
  return isUniqueViolation(err, 'projects_code_unique')
    ? new DomainError('PROJECT_CODE_TAKEN', 409, 'A project with this code already exists')
    : err;
}

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  const write = [app.authenticate, requirePermission('masters.write')];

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

  app.get('/api/projects/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const [row] = await app.db.select().from(projects).where(eq(projects.id, id));
    if (!row) throw notFound();
    return row;
  });

  app.post('/api/projects', { preHandler: write }, async (req, reply) => {
    const body = projectCreateSchema.parse(req.body);
    await assertClient(app.db, body.clientPartyId);
    try {
      const created = await app.db.transaction(async (tx) => {
        const [row] = await tx.insert(projects).values(body).returning();
        await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'projects', entityId: row!.id, after: row });
        return row!;
      });
      return reply.status(201).send(created);
    } catch (err) {
      throw codeTaken(err);
    }
  });

  app.patch('/api/projects/:id', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = projectPatchSchema.parse(req.body);
    try {
      return await app.db.transaction(async (tx) => {
        const [before] = await tx.select().from(projects).where(eq(projects.id, id)).for('update');
        if (!before) throw notFound();
        const merged = { ...before, ...patch };
        z.object({}).passthrough().superRefine((_, ctx) => geofenceRule(merged, ctx)).parse({});
        if (patch.clientPartyId !== undefined) await assertClient(tx, patch.clientPartyId);
        const [after] = await tx.update(projects).set(patch).where(eq(projects.id, id)).returning();
        await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'projects', entityId: id, before, after });
        return after!;
      });
    } catch (err) {
      throw codeTaken(err);
    }
  });
}
