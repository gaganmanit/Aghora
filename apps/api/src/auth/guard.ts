import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { can, type Permission, type Role } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { userProjects, users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { verifyAccessToken } from './tokens.js';

export interface AuthUser {
  id: string;
  role: Role;
  /** Projects assigned via user_projects (binding only for supervisors). */
  projectIds: string[];
}

/** The signed-in caller: the user plus the session their access token was issued for. */
export interface RequestUser extends AuthUser {
  sessionId: string;
}

type PreHandler = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

const unauthenticated = () => new DomainError('UNAUTHENTICATED', 401, 'Sign in required');

export async function projectIdsOf(db: DbOrTx, userId: string): Promise<string[]> {
  const rows = await db
    .select({ projectId: userProjects.projectId })
    .from(userProjects)
    .where(eq(userProjects.userId, userId))
    .orderBy(userProjects.projectId);
  return rows.map((r) => r.projectId);
}

/**
 * Adds `app.authenticate`: a preHandler that checks the Bearer access token and sets
 * `req.user`. Role and active status are read from the database on every request, so a
 * deactivated user or a role change takes effect immediately.
 */
export function registerGuard(app: FastifyInstance): void {
  app.decorateRequest('user', null as unknown as RequestUser);
  app.decorate('authenticate', async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthenticated();
    const claims = await verifyAccessToken(app.config.JWT_SECRET, header.slice('Bearer '.length));
    if (!claims) throw unauthenticated();
    const [user] = await app.db
      .select({ id: users.id, role: users.role, active: users.active })
      .from(users)
      .where(eq(users.id, claims.sub));
    if (!user?.active) throw unauthenticated();
    req.user = { id: user.id, role: user.role, sessionId: claims.sid, projectIds: await projectIdsOf(app.db, user.id) };
  });
}

const forbidden = () => new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');

/** preHandler (after `app.authenticate`) allowing only the given roles. */
export function requireRole(...roles: Role[]): PreHandler {
  return async (req) => {
    if (!roles.includes(req.user.role)) throw forbidden();
  };
}

/** preHandler (after `app.authenticate`) allowing roles that hold `permission`. */
export function requirePermission(permission: Permission): PreHandler {
  return async (req) => {
    if (!can(req.user.role, permission)) throw forbidden();
  };
}

/** Supervisors may only touch their assigned projects; other roles see all projects. */
export function assertProjectAccess(user: AuthUser, projectId: string): void {
  if (user.role === 'supervisor' && !user.projectIds.includes(projectId)) {
    throw new DomainError('PROJECT_FORBIDDEN', 403, 'You are not assigned to this project');
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: PreHandler;
  }
  interface FastifyRequest {
    /** Set by `app.authenticate`; only present on routes that use it. */
    user: RequestUser;
  }
}
