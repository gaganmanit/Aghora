import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gte, lt, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { dateSchema } from '@aghora/shared';
import { requireRole } from '../auth/guard.js';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { maskAudit } from './mask.js';

/**
 * Pass 11, 4.9 (research D4): who changed this? The audit trail, newest first, 50 a page, for the
 * owner and the accountant only. Secrets are hidden and bank numbers cut to their last four
 * digits (`maskAudit`). Dates are India days. The audit trail the books must keep: CA to confirm.
 */
const PAGE = 50;
const query = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    actorId: z.string().uuid().optional(),
    entity: z.string().trim().min(1).max(60).optional(),
    entityId: z.string().trim().min(1).max(120).optional(),
    cursor: z.coerce.number().int().positive().optional(),
  })
  .strict();

/** The instant an India day starts. */
const istStart = (day: string) => new Date(`${day}T00:00:00+05:30`);
const nextDay = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

export async function auditRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/audit', { preHandler: [app.authenticate, requireRole('owner', 'accountant')] }, async (req, reply) => {
    const q = query.parse(req.query);
    reply.header('cache-control', 'no-store');
    const conds: Array<SQL | undefined> = [
      q.from ? gte(auditLog.at, istStart(q.from)) : undefined,
      q.to ? lt(auditLog.at, istStart(nextDay(q.to))) : undefined,
      q.actorId ? eq(auditLog.actorId, q.actorId) : undefined,
      q.entity ? eq(auditLog.entity, q.entity) : undefined,
      q.entityId ? eq(auditLog.entityId, q.entityId) : undefined,
      q.cursor ? lt(auditLog.id, q.cursor) : undefined,
    ];
    const rows = await app.db
      .select({
        id: auditLog.id,
        at: auditLog.at,
        actorId: auditLog.actorId,
        actorName: users.name,
        role: auditLog.role,
        action: auditLog.action,
        entity: auditLog.entity,
        entityId: auditLog.entityId,
        before: auditLog.before,
        after: auditLog.after,
        device: auditLog.device,
      })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorId))
      .where(and(...conds))
      .orderBy(desc(auditLog.id))
      .limit(PAGE + 1);
    const page = rows.slice(0, PAGE).map((r) => ({ ...r, before: maskAudit(r.before), after: maskAudit(r.after) }));
    return { rows: page, nextCursor: rows.length > PAGE ? page.at(-1)!.id : null };
  });

  // The person filter: everyone who has a user record (the audit page's own list, for the accountant too).
  app.get('/api/audit/people', { preHandler: [app.authenticate, requireRole('owner', 'accountant')] }, async () => {
    const people = await app.db.select({ id: users.id, name: users.name, role: users.role }).from(users).orderBy(users.name);
    return { people };
  });
}
