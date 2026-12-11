import type { FastifyInstance } from 'fastify';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import { sessions, users } from '../db/schema/identity.js';
import { publicUser } from '../masters/users.js';
import { projectIdsOf } from './guard.js';
import { hashRefreshSecret, newRefreshToken, REFRESH_TOKEN_TTL_MS, signAccessToken } from './tokens.js';

type UserRow = typeof users.$inferSelect;

/** What a successful sign-in returns: the token pair and the signed-in user. */
export interface SignInResult {
  accessToken: string;
  refreshToken: string;
  user: ReturnType<typeof publicUser> & { projectIds: string[] };
}

/**
 * Opens a session (refresh-token family) for `user` and issues its first token pair. Used by
 * password sign-in and by the SSO sign-in; `audit`, when given, is written in the same
 * transaction as the session row.
 */
export async function startSession(
  app: FastifyInstance,
  user: UserRow,
  meta: { device: string; ip: string },
  audit?: (sessionId: string) => AuditEvent,
): Promise<SignInResult> {
  const refresh = newRefreshToken();
  const refreshHash = await hashRefreshSecret(refresh.secret);
  await app.db.transaction(async (tx) => {
    await tx.insert(sessions).values({
      id: refresh.sessionId,
      userId: user.id,
      refreshHash,
      device: meta.device,
      ip: meta.ip,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    });
    if (audit) await writeAudit(tx, audit(refresh.sessionId));
  });
  return {
    accessToken: await signAccessToken(app.config.JWT_SECRET, { sub: user.id, role: user.role, sid: refresh.sessionId }),
    refreshToken: refresh.token,
    user: { ...publicUser(user), projectIds: await projectIdsOf(app.db, user.id) },
  };
}
