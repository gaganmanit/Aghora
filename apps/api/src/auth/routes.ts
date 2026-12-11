import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { auditContext, writeAudit } from '../audit/audit.js';
import { sessions, users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { publicUser } from '../masters/users.js';
import { projectIdsOf } from './guard.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  hashRefreshSecret,
  newRefreshToken,
  parseRefreshToken,
  REFRESH_TOKEN_TTL_MS,
  signAccessToken,
  verifyRefreshSecret,
} from './tokens.js';
import { newTotpSecret, verifyTotp } from './totp.js';

/**
 * Counts login attempts per key in a sliding window, in memory (one API process in R1).
 * An attempt is reserved synchronously before any async work, so parallel requests cannot
 * all slip past the check. A successful login releases its slot.
 */
export class LoginRateLimiter {
  private readonly attempts = new Map<string, number[]>();

  constructor(
    private readonly max = 10,
    private readonly windowMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const kept = (this.attempts.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length > 0) this.attempts.set(key, kept);
    else this.attempts.delete(key);
    return kept;
  }

  /** Reserves an attempt for the key. Returns false, recording nothing, when the key is at its cap. */
  tryReserve(key: string): boolean {
    if (this.attempts.size > 10_000) {
      for (const k of [...this.attempts.keys()]) this.recent(k);
    }
    const kept = this.recent(key);
    if (kept.length >= this.max) return false;
    this.attempts.set(key, [...kept, this.now()]);
    return true;
  }

  /** Gives back the most recent reservation (after a successful login). */
  release(key: string): void {
    const kept = this.recent(key);
    kept.pop();
    if (kept.length > 0) this.attempts.set(key, kept);
    else this.attempts.delete(key);
  }
}

const loginBody = z.object({
  phone: z.string().trim().min(1).max(20),
  password: z.string().min(1).max(200),
  totp: z.string().trim().max(10).optional(),
  device: z.string().trim().min(1).max(200),
});
const refreshBody = z.object({ refreshToken: z.string().min(1).max(200) });
const totpEnableBody = z.object({ code: z.string().trim().min(1).max(10) });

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

  app.post('/api/auth/login', async (req) => {
    const body = loginBody.parse(req.body);
    const limitKey = `${body.phone}|${req.ip}`;
    // Reserved before any await; the slot is released only if the login succeeds.
    if (!limiter.tryReserve(limitKey)) {
      throw new DomainError('RATE_LIMITED', 429, 'Too many login attempts; try again in 15 minutes');
    }

    const [user] = await app.db.select().from(users).where(eq(users.phone, body.phone));
    const passwordOk = await verifyPassword(user?.passwordHash ?? (await dummyHash), body.password);
    if (!user || !passwordOk || !user.active) throw invalidCredentials();

    if (user.totpEnabled && user.totpSecret) {
      if (!body.totp) throw new DomainError('TOTP_REQUIRED', 401, 'Enter the code from your authenticator app');
      if (!verifyTotp(user.totpSecret, body.totp)) {
        throw new DomainError('TOTP_INVALID', 401, 'The authenticator code is not valid');
      }
    }

    limiter.release(limitKey);
    const refresh = newRefreshToken();
    await app.db.insert(sessions).values({
      id: refresh.sessionId,
      userId: user.id,
      refreshHash: await hashRefreshSecret(refresh.secret),
      device: body.device,
      ip: req.ip,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    });
    return {
      accessToken: await signAccessToken(app.config.JWT_SECRET, { sub: user.id, role: user.role }),
      refreshToken: refresh.token,
      user: { ...publicUser(user), projectIds: await projectIdsOf(app.db, user.id) },
    };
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
      accessToken: await signAccessToken(app.config.JWT_SECRET, { sub: user.id, role: user.role }),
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
    if (user!.totpEnabled) {
      throw new DomainError('TOTP_ALREADY_ENABLED', 409, 'Two-factor authentication is already on');
    }
    const { secret, otpauthUrl } = newTotpSecret(user!.phone);
    await app.db.update(users).set({ totpSecret: secret }).where(eq(users.id, user!.id));
    return { secret, otpauthUrl };
  });

  app.post('/api/auth/totp/enable', { preHandler: app.authenticate }, async (req) => {
    const { code } = totpEnableBody.parse(req.body);
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    if (user!.totpEnabled) {
      throw new DomainError('TOTP_ALREADY_ENABLED', 409, 'Two-factor authentication is already on');
    }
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
}
