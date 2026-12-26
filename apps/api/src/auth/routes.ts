import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { normaliseIndianMobile } from '@aghora/shared';
import { sessions, users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { publicUser } from '../masters/users.js';
import { accountRoutes, ssoAccount } from './account.js';
import { emailAuthRoutes } from './email.js';
import { LoginRateLimiter } from './rate-limit.js';
import { hashPassword, verifyPassword } from './password.js';
import { startSession } from './session.js';
import { ssoRoutes } from './sso.js';
import {
  hashRefreshSecret,
  newRefreshToken,
  parseRefreshToken,
  REFRESH_TOKEN_TTL_MS,
  signAccessToken,
  verifyRefreshSecret,
} from './tokens.js';
import { newTotpSecret, verifyTotp } from './totp.js';

const loginBody = z.object({
  phone: z.string().trim().min(1).max(20),
  password: z.string().min(1).max(200),
  totp: z.string().trim().max(10).optional(),
  device: z.string().trim().min(1).max(200),
});
const refreshBody = z.object({ refreshToken: z.string().min(1).max(200) });

const invalidCredentials = () => new DomainError('INVALID_CREDENTIALS', 401, 'Invalid phone or password');
const invalidToken = () => new DomainError('INVALID_TOKEN', 401, 'Invalid refresh token');
const sessionRevoked = () => new DomainError('SESSION_REVOKED', 401, 'Session has been revoked; sign in again');
const sessionExpired = () => new DomainError('SESSION_EXPIRED', 401, 'Session has expired; sign in again');

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const limiter = new LoginRateLimiter();
  // Verified against when the phone is unknown, so that case takes as long as a wrong password.
  const dummyHash = hashPassword('dummy-password-for-timing');

  async function revokeSession(id: string): Promise<void> {
    await app.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
  }

  /**
   * The user with the ten digits, else one saved exactly as typed (a pair that clashed when
   * 0128 moved phones to ten digits was left as it was, and still signs in as saved). Review M-6:
   * when the ten-digit user's password does not match and another user is saved exactly as typed,
   * that user's password is tried too, so the second of a clashing pair is not locked out.
   */
  async function userByPhone(phone: string, typed: string, password: string) {
    const [user] = await app.db.select().from(users).where(eq(users.phone, phone));
    const exact = typed.trim();
    const passwordOk = await verifyPassword(user?.passwordHash ?? (await dummyHash), password);
    if ((user && passwordOk) || exact === phone) return { user, passwordOk };
    const [asTyped] = await app.db.select().from(users).where(eq(users.phone, exact));
    if (!asTyped || asTyped.id === user?.id) return { user, passwordOk };
    if (!user) return { user: asTyped, passwordOk: await verifyPassword(asTyped.passwordHash, password) };
    return (await verifyPassword(asTyped.passwordHash, password)) ? { user: asTyped, passwordOk: true } : { user, passwordOk: false };
  }

  app.post('/api/auth/login', async (req) => {
    const body = loginBody.parse(req.body);
    // Pass 11, 4.1: "+91 98000 00000", "09800000000" and "9800000000" are the same phone.
    const phone = normaliseIndianMobile(body.phone);
    const limitKey = `${phone}|${req.ip}`;
    // Reserved before any await; the slot is released only if the login succeeds.
    if (!limiter.tryReserve(limitKey)) {
      throw new DomainError('RATE_LIMITED', 429, 'Too many login attempts; try again in 15 minutes');
    }

    const { user, passwordOk } = await userByPhone(phone, body.phone, body.password);
    // An owner linked to the urjaai SSO has no usable password: it is the SSO or an email code.
    if (!user || !passwordOk || !user.active || user.ssoUsername !== null) throw invalidCredentials();

    if (user.totpEnabled && user.totpSecret) {
      if (!body.totp) throw new DomainError('TOTP_REQUIRED', 401, 'Enter the code from your authenticator app');
      if (!verifyTotp(user.totpSecret, body.totp)) {
        throw new DomainError('TOTP_INVALID', 401, 'The authenticator code is not valid');
      }
    }

    limiter.release(limitKey);
    return startSession(app, user, { device: body.device, ip: req.ip });
  });

  /** Rotates the refresh token. Presenting a superseded token revokes the session. */
  app.post('/api/auth/refresh', async (req) => {
    const parsed = parseRefreshToken(refreshBody.parse(req.body).refreshToken);
    if (!parsed) throw invalidToken();
    const [session] = await app.db.select().from(sessions).where(eq(sessions.id, parsed.sessionId));
    if (!session) throw invalidToken();
    if (session.revokedAt) throw sessionRevoked();
    if (session.expiresAt.getTime() <= Date.now()) throw sessionExpired();
    if (!(await verifyRefreshSecret(session.refreshHash, parsed.secret))) {
      await revokeSession(session.id); // an old token is being replayed: assume theft
      throw sessionRevoked();
    }
    const [user] = await app.db.select().from(users).where(eq(users.id, session.userId));
    if (!user?.active) {
      await revokeSession(session.id);
      throw sessionRevoked();
    }

    const next = newRefreshToken(session.id);
    const rotated = await app.db
      .update(sessions)
      .set({
        refreshHash: await hashRefreshSecret(next.secret),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      })
      // Only if nobody rotated it meanwhile: two concurrent uses of one token count as reuse.
      .where(
        and(eq(sessions.id, session.id), eq(sessions.refreshHash, session.refreshHash), isNull(sessions.revokedAt)),
      )
      .returning({ id: sessions.id });
    if (rotated.length === 0) {
      await revokeSession(session.id);
      throw sessionRevoked();
    }
    return {
      accessToken: await signAccessToken(app.config.JWT_SECRET, { sub: user.id, role: user.role, sid: session.id }),
      refreshToken: next.token,
    };
  });

  /** Revokes the session of the given refresh token. Always 204, so it reveals nothing. */
  app.post('/api/auth/logout', async (req, reply) => {
    const parsed = parseRefreshToken(refreshBody.parse(req.body).refreshToken);
    if (parsed) {
      const [session] = await app.db.select().from(sessions).where(eq(sessions.id, parsed.sessionId));
      if (session && (await verifyRefreshSecret(session.refreshHash, parsed.secret))) {
        await revokeSession(session.id);
      }
    }
    return reply.status(204).send();
  });

  app.get('/api/me', { preHandler: app.authenticate }, async (req) => {
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    return { ...publicUser(user!), projectIds: req.user.projectIds };
  });

  /** Stores a new pending secret; it takes effect only after /totp/enable. */
  app.post('/api/auth/totp/setup', { preHandler: app.authenticate }, async (req) => {
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    if (user!.ssoUsername !== null) throw ssoAccount();
    if (user!.totpEnabled) {
      throw new DomainError('TOTP_ALREADY_ENABLED', 409, 'Two-factor authentication is already on');
    }
    const { secret, otpauthUrl } = newTotpSecret(user!.phone ?? user!.name);
    await app.db.update(users).set({ totpSecret: secret }).where(eq(users.id, user!.id));
    return { secret, otpauthUrl };
  });

  await app.register(accountRoutes);
  await app.register(ssoRoutes);
  await app.register(emailAuthRoutes);
}
