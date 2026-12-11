import { randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { jwtVerify, SignJWT } from 'jose';
import type { Role } from '@aghora/shared';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface AccessClaims {
  sub: string;
  role: Role;
}

const key = (secret: string) => new TextEncoder().encode(secret);

/** HS256 JWT carrying `{ sub, role }`, valid for 15 minutes. */
export async function signAccessToken(secret: string, claims: AccessClaims): Promise<string> {
  return new SignJWT({ role: claims.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(key(secret));
}

/** The token's claims, or null if it is malformed, forged or expired. */
export async function verifyAccessToken(secret: string, token: string): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string' || typeof payload.role !== 'string') return null;
    return { sub: payload.sub, role: payload.role as Role };
  } catch {
    return null;
  }
}

/**
 * A refresh token is `<sessionId>.<secret>`: the id finds the session row, the secret
 * (32 random bytes, base64url) is checked against the row's argon2 hash.
 */
export interface RefreshToken {
  sessionId: string;
  secret: string;
  token: string;
}

export function newRefreshToken(sessionId: string = randomUUID()): RefreshToken {
  const secret = randomBytes(32).toString('base64url');
  return { sessionId, secret, token: `${sessionId}.${secret}` };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRefreshToken(token: string): { sessionId: string; secret: string } | null {
  const dot = token.indexOf('.');
  if (dot < 0) return null;
  const sessionId = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!UUID.test(sessionId) || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  return { sessionId, secret };
}

export function hashRefreshSecret(secret: string): Promise<string> {
  return argon2.hash(secret, { type: argon2.argon2id });
}

export function verifyRefreshSecret(hash: string, secret: string): Promise<boolean> {
  return argon2.verify(hash, secret);
}
