import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull, max } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, normaliseIndianMobile } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { projectIdsOf, requirePermission } from '../auth/guard.js';
import { hashPassword } from '../auth/password.js';
import type { DbOrTx } from '../db/client.js';
import { ROLES, sessions, userProjects, users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { DomainError, isUniqueViolation } from '../errors.js';

type UserRow = typeof users.$inferSelect;

/** A user as the API shows it: never the password hash or TOTP secret. */
export function publicUser(u: UserRow) {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    /** Set for an owner who signs in through the urjaai SSO (no ERP password). */
    ssoUsername: u.ssoUsername,
    email: u.email,
    role: u.role,
    active: u.active,
    totpEnabled: u.totpEnabled,
    createdAt: u.createdAt,
  };
}

/** Revokes every live session of a user; returns how many were revoked. */
export async function revokeUserSessions(db: DbOrTx, userId: string): Promise<number> {
  const rows = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return rows.length;
}

/**
 * Pass 11, 4.1: an Indian mobile is stored as its ten digits (normaliseIndianMobile), so
 * "+91 98000 00000" and "9800000000" are one user. A foreign number keeps its + and digits.
 */
export const phoneSchema = z
  .string()
  .trim()
  .transform(normaliseIndianMobile)
  .pipe(z.string().regex(/^\+?\d{10,15}$/, 'Phone must be 10 to 15 digits'));
export const passwordSchema = z.string().min(8, 'Password must be at least 8 characters').max(200);

/** Lower-cased: email sign-in ignores case, so two users must not differ only in it. */
export const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address').max(200);

const createBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    phone: phoneSchema,
    email: emailSchema.nullish(),
    password: passwordSchema,
    role: z.enum(ROLES),
    /** Pass 11, 4.2: the sites a new supervisor works on, written with the user. */
    projectIds: z.array(z.string().uuid()).max(500).optional(),
  })
  .strict();

const patchBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    phone: phoneSchema,
    email: emailSchema.nullable(),
    password: passwordSchema,
    role: z.enum(ROLES),
    active: z.boolean(),
  })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, 'Nothing to update');

const idParams = z.object({ id: z.string().uuid() });
const projectsBody = z.object({ projectIds: z.array(z.string().uuid()).max(500) }).strict();

const userNotFound = () => new DomainError('USER_NOT_FOUND', 404, 'User not found');

function uniqueError(err: unknown): unknown {
  if (isUniqueViolation(err, 'users_phone_unique')) {
    return new DomainError('PHONE_TAKEN', 409, 'A user with this phone already exists');
  }
  if (isUniqueViolation(err, 'users_email_unique')) {
    return new DomainError('EMAIL_TAKEN', 409, 'A user with this email already exists');
  }
  return err;
}

/** Owner-only user administration. */
export async function userRoutes(app: FastifyInstance): Promise<void> {
  const preHandler = [app.authenticate, requirePermission('users.manage')];

  app.get('/api/users', { preHandler }, async () => {
    const rows = await app.db.select().from(users).orderBy(users.name);
    const links = await app.db.select().from(userProjects);
    // Pass 11, 4.2: sessions are never deleted, so the latest one is the last sign-in.
    const signIns = await app.db
      .select({ userId: sessions.userId, at: max(sessions.createdAt) })
      .from(sessions)
      .groupBy(sessions.userId);
    const lastSignIn = new Map(signIns.map((s) => [s.userId, s.at]));
    return rows.map((u) => ({
      ...publicUser(u),
      projectIds: links.filter((l) => l.userId === u.id).map((l) => l.projectId),
      lastSignInAt: lastSignIn.get(u.id) ?? null,
    }));
  });

  app.post('/api/users', { preHandler }, async (req, reply) => {
    const body = createBody.parse(req.body);
    const passwordHash = await hashPassword(body.password);
    try {
      const created = await app.db.transaction(async (tx) => {
        const projectIds = [...new Set(body.projectIds ?? [])];
        if (projectIds.length > 0) {
          const found = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(and(inArray(projects.id, projectIds), eq(projects.status, 'active')));
          if (found.length !== projectIds.length) {
            throw new DomainError('UNKNOWN_REFERENCE', 422, ERROR_MESSAGES.USER_PROJECT_UNKNOWN);
          }
        }
        const [row] = await tx
          .insert(users)
          .values({ name: body.name, phone: body.phone, email: body.email ?? null, role: body.role, passwordHash })
          .returning();
        const user = publicUser(row!);
        if (projectIds.length > 0) {
          await tx.insert(userProjects).values(projectIds.map((projectId) => ({ userId: user.id, projectId })));
        }
        const saved = { ...user, projectIds: await projectIdsOf(tx, user.id) };
        await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'users', entityId: user.id, after: saved });
        return saved;
      });
      return reply.status(201).send(created);
    } catch (err) {
      throw uniqueError(err);
    }
  });

  app.patch('/api/users/:id', { preHandler }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = patchBody.parse(req.body);
    const { password: newPassword, ...fields } = patch;
    const passwordHash = newPassword ? await hashPassword(newPassword) : undefined;
    try {
      return await app.db.transaction(async (tx) => {
        // Serialize owner reductions in a stable order while permitting foreign-key KEY SHARE checks.
        const activeOwners = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.role, 'owner'), eq(users.active, true)))
          .orderBy(asc(users.id))
          .for('no key update');
        if (!activeOwners.some((owner) => owner.id === req.user.id)) {
          throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to manage users.');
        }
        const [before] = await tx.select().from(users).where(eq(users.id, id)).for('no key update');
        if (!before) throw userNotFound();

        const losesOwner =
          before.role === 'owner' &&
          before.active &&
          (fields.active === false || (fields.role !== undefined && fields.role !== 'owner'));
        if (losesOwner && activeOwners.every((o) => o.id === id)) {
          throw new DomainError('LAST_OWNER', 409, 'At least one active owner must remain');
        }

        const [after] = await tx
          .update(users)
          .set({ ...fields, ...(passwordHash ? { passwordHash } : {}) })
          .where(eq(users.id, id))
          .returning();
        // Pass 11, 4.3: a new phone ends the sign-ins made with the old one, as a new password does.
        const phoneChanged = fields.phone !== undefined && fields.phone !== before.phone;
        if ((before.active && after!.active === false) || passwordHash || phoneChanged) {
          await revokeUserSessions(tx, id);
        }
        const user = publicUser(after!);
        await writeAudit(tx, {
          ...auditContext(req),
          action: 'update',
          entity: 'users',
          entityId: id,
          before: publicUser(before),
          after: passwordHash ? { ...user, passwordChanged: true } : user,
        });
        return user;
      });
    } catch (err) {
      throw uniqueError(err);
    }
  });

  app.post('/api/users/:id/sessions/revoke', { preHandler }, async (req) => {
    const { id } = idParams.parse(req.params);
    return app.db.transaction(async (tx) => {
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, id));
      if (!user) throw userNotFound();
      const revoked = await revokeUserSessions(tx, id);
      await writeAudit(tx, {
        ...auditContext(req),
        action: 'sessions.revoke',
        entity: 'users',
        entityId: id,
        after: { revoked },
      });
      return { revoked };
    });
  });

  app.put('/api/users/:id/projects', { preHandler }, async (req) => {
    const { id } = idParams.parse(req.params);
    const projectIds = [...new Set(projectsBody.parse(req.body).projectIds)];
    return app.db.transaction(async (tx) => {
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, id)).for('update');
      if (!user) throw userNotFound();
      if (projectIds.length > 0) {
        const found = await tx.select({ id: projects.id }).from(projects).where(inArray(projects.id, projectIds));
        if (found.length !== projectIds.length) {
          throw new DomainError('UNKNOWN_PROJECT', 400, 'One or more projects do not exist');
        }
      }
      const before = await projectIdsOf(tx, id);
      await tx.delete(userProjects).where(eq(userProjects.userId, id));
      if (projectIds.length > 0) {
        await tx.insert(userProjects).values(projectIds.map((projectId) => ({ userId: id, projectId })));
      }
      const after = await projectIdsOf(tx, id);
      await writeAudit(tx, {
        ...auditContext(req),
        action: 'update',
        entity: 'user_projects',
        entityId: id,
        before: { projectIds: before },
        after: { projectIds: after },
      });
      return { projectIds: after };
    });
  });
}
