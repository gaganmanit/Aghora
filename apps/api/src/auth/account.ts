import type { FastifyInstance } from 'fastify';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { auditContext, writeAudit } from '../audit/audit.js';
import { sessions, users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { passwordSchema, publicUser } from '../masters/users.js';
import { hashPassword, verifyPassword } from './password.js';
import { verifyTotp } from './totp.js';
import { LoginRateLimiter } from './rate-limit.js';

const passwordBody = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
});
const totpEnableBody = z.object({
  code: z.string().trim().min(1).max(10),
  password: z.string().min(1).max(200),
});
const totpDisableBody = totpEnableBody;

const wrongPassword = () => new DomainError('INVALID_CREDENTIALS', 401, 'Your password is not correct');
/** The caller is an owner who signs in through the urjaai SSO: no ERP password or TOTP to manage. */
export const ssoAccount = () =>
  new DomainError('SSO_ACCOUNT', 409, 'You sign in with urjaai SSO; this account has no ERP password or authenticator code');
const alreadyOn = () => new DomainError('TOTP_ALREADY_ENABLED', 409, 'Two-factor authentication is already on');

/**
 * Self-service account changes for the signed-in user: password, and two-step sign-in (TOTP)
 * on/off. Each re-checks the current password, so a stolen access token alone cannot do them.
 */
export async function accountRoutes(app: FastifyInstance): Promise<void> {
  // Failed password checks per user, so a stolen access token cannot be used to guess the password.
  const limiter = new LoginRateLimiter();

  /**
   * Throws unless `password` is the user's current one. The attempt slot is kept until the whole
   * action succeeds (then released), so wrong codes count against the limit too.
   */
  async function checkPassword(userId: string, hash: string, password: string): Promise<void> {
    if (!limiter.tryReserve(userId)) {
      throw new DomainError('RATE_LIMITED', 429, 'Too many attempts; try again in 15 minutes');
    }
    if (!(await verifyPassword(hash, password))) throw wrongPassword();
  }

  /**
   * Runs `fn` after the password check. Only a wrong password or a wrong TOTP code keeps the
   * attempt slot; any other failure (state or session problems) gives it back.
   */
  async function guarded<T>(
    user: { id: string; passwordHash: string; ssoUsername: string | null },
    password: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (user.ssoUsername !== null) throw ssoAccount();
    const userId = user.id;
    await checkPassword(userId, user.passwordHash, password);
    try {
      const out = await fn();
      limiter.release(userId);
      return out;
    } catch (err) {
      if (!(err instanceof DomainError && (err.code === 'TOTP_INVALID' || err.code === 'INVALID_CREDENTIALS'))) {
        limiter.release(userId);
      }
      throw err;
    }
  }

  /**
   * Changes the caller's own password. Every OTHER session of the user is revoked; the session
   * the access token was issued for (`req.user.sessionId`) stays signed in (no new tokens are issued).
   */
  app.post('/api/auth/password', { preHandler: app.authenticate }, async (req, reply) => {
    const body = passwordBody.parse(req.body);
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    const revoked = await guarded(user!, body.currentPassword, async () => {
      const [own] = await app.db.select().from(sessions).where(eq(sessions.id, req.user.sessionId));
      if (!own || own.userId !== user!.id || own.revokedAt || own.expiresAt.getTime() <= Date.now()) {
        throw new DomainError('SESSION_REVOKED', 401, 'Session has been revoked; sign in again');
      }
      const passwordHash = await hashPassword(body.newPassword);
      return app.db.transaction(async (tx) => {
        await tx.update(users).set({ passwordHash }).where(eq(users.id, user!.id));
        const rows = await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(sessions.userId, user!.id), isNull(sessions.revokedAt), ne(sessions.id, own.id)))
          .returning({ id: sessions.id });
        await writeAudit(tx, {
          ...auditContext(req),
          action: 'user.password_changed',
          entity: 'users',
          entityId: user!.id,
          after: { otherSessionsRevoked: rows.length },
        });
        return rows.length;
      });
    });
    return reply.send({ revoked });
  });

  app.post('/api/auth/totp/enable', { preHandler: app.authenticate }, async (req) => {
    const { code, password } = totpEnableBody.parse(req.body);
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    return guarded(user!, password, async () => {
      if (user!.totpEnabled) throw alreadyOn();
      if (!user!.totpSecret) throw new DomainError('TOTP_NOT_SET_UP', 409, 'Run TOTP setup first');
      if (!verifyTotp(user!.totpSecret, code)) {
        throw new DomainError('TOTP_INVALID', 400, 'The authenticator code is not valid');
      }
      return app.db.transaction(async (tx) => {
        const [after] = await tx.update(users).set({ totpEnabled: true }).where(eq(users.id, user!.id)).returning();
        const view = publicUser(after!);
        await writeAudit(tx, {
          ...auditContext(req),
          action: 'totp.enable',
          entity: 'users',
          entityId: user!.id,
          before: publicUser(user!),
          after: view,
        });
        return view;
      });
    });
  });

  /** Turns off the caller's own two-step sign-in; needs the password and a current code. */
  app.post('/api/auth/totp/disable', { preHandler: app.authenticate }, async (req) => {
    const { code, password } = totpDisableBody.parse(req.body);
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    return guarded(user!, password, async () => {
      if (!user!.totpEnabled || !user!.totpSecret) {
        throw new DomainError('TOTP_NOT_ENABLED', 409, 'Two-factor authentication is not on');
      }
      if (!verifyTotp(user!.totpSecret, code)) {
        throw new DomainError('TOTP_INVALID', 400, 'The authenticator code is not valid');
      }
      return app.db.transaction(async (tx) => {
        const [after] = await tx
          .update(users)
          .set({ totpEnabled: false, totpSecret: null })
          .where(eq(users.id, user!.id))
          .returning();
        const view = publicUser(after!);
        await writeAudit(tx, {
          ...auditContext(req),
          action: 'totp.disable',
          entity: 'users',
          entityId: user!.id,
          before: publicUser(user!),
          after: view,
        });
        return view;
      });
    });
  });
}
