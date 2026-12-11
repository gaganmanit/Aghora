import type { FastifyInstance } from 'fastify';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { auditContext, writeAudit } from '../audit/audit.js';
import { sessions, users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { passwordSchema, publicUser } from '../masters/users.js';
import { hashPassword, verifyPassword } from './password.js';
import { parseRefreshToken, verifyRefreshSecret } from './tokens.js';
import { verifyTotp } from './totp.js';
import { LoginRateLimiter } from './routes.js';

const passwordBody = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
  /** The caller's own refresh token: identifies the session to keep signed in. */
  refreshToken: z.string().min(1).max(200),
});
const totpEnableBody = z.object({ code: z.string().trim().min(1).max(10), password: z.string().min(1).max(200) });
const totpDisableBody = totpEnableBody;

const wrongPassword = () => new DomainError('INVALID_CREDENTIALS', 401, 'Your password is not correct');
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
   * Changes the caller's own password. Every OTHER session of the user is revoked; the session
   * whose refresh token is sent in the body stays signed in (no new tokens are issued).
   */
  app.post('/api/auth/password', { preHandler: app.authenticate }, async (req, reply) => {
    const body = passwordBody.parse(req.body);
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    await checkPassword(user!.id, user!.passwordHash, body.currentPassword);

    const parsed = parseRefreshToken(body.refreshToken);
    const [own] = parsed ? await app.db.select().from(sessions).where(eq(sessions.id, parsed.sessionId)) : [];
    if (!parsed || !own || own.userId !== user!.id || own.revokedAt || !(await verifyRefreshSecret(own.refreshHash, parsed.secret))) {
      throw new DomainError('INVALID_TOKEN', 401, 'Invalid refresh token');
    }

    const passwordHash = await hashPassword(body.newPassword);
    const revoked = await app.db.transaction(async (tx) => {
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
    limiter.release(user!.id);
    return reply.send({ revoked });
  });

  app.post('/api/auth/totp/enable', { preHandler: app.authenticate }, async (req) => {
    const { code, password } = totpEnableBody.parse(req.body);
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    await checkPassword(user!.id, user!.passwordHash, password);
    if (user!.totpEnabled) throw alreadyOn();
    if (!user!.totpSecret) throw new DomainError('TOTP_NOT_SET_UP', 409, 'Run TOTP setup first');
    if (!verifyTotp(user!.totpSecret, code)) {
      throw new DomainError('TOTP_INVALID', 400, 'The authenticator code is not valid');
    }
    const result = await app.db.transaction(async (tx) => {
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
    limiter.release(user!.id);
    return result;
  });

  /** Turns off the caller's own two-step sign-in; needs the password and a current code. */
  app.post('/api/auth/totp/disable', { preHandler: app.authenticate }, async (req) => {
    const { code, password } = totpDisableBody.parse(req.body);
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    await checkPassword(user!.id, user!.passwordHash, password);
    if (!user!.totpEnabled || !user!.totpSecret) {
      throw new DomainError('TOTP_NOT_ENABLED', 409, 'Two-factor authentication is not on');
    }
    if (!verifyTotp(user!.totpSecret, code)) {
      throw new DomainError('TOTP_INVALID', 400, 'The authenticator code is not valid');
    }
    const result = await app.db.transaction(async (tx) => {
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
    limiter.release(user!.id);
    return result;
  });
}
