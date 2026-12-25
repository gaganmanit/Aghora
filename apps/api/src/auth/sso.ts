import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { LoginRateLimiter } from './rate-limit.js';
import { startSession, type SignInResult } from './session.js';

/**
 * Owner sign-in through the urjaai SSO.
 *
 * The host nginx protects exactly one location, `= /api/auth/sso`, with the SSO's
 * `auth_request`; only there does it pass X-SSO-User / X-SSO-Role (from the SSO) and
 * X-SSO-Secret (SSO_PROXY_SECRET, written into the vhost). Every other location blanks the
 * three headers. The secret is what proves a request came through that location: the browser
 * sends the SSO cookie everywhere, so headers alone would be trivially forged.
 *
 * GET /api/auth/sso opens a normal session and hands the token pair to the web app through a
 * single-use code in the URL fragment (`/sso#code=...`, never sent to any server or logged);
 * the app swaps it for the tokens with POST /api/auth/sso/exchange.
 *
 * The SSO cookie exists only on the SSO's own domain. When the app is also served from another
 * domain (APP_URL), its sign-in link goes to SSO_URL/api/auth/sso?app=1 and the code comes back
 * to APP_URL. That address comes from the settings, never from the request.
 */

export const SSO_CODE_TTL_MS = 60_000;

/** Single-use codes for token pairs, in memory (one API process in R1). */
export class SsoCodeStore {
  private readonly codes = new Map<string, { result: SignInResult; expiresAt: number }>();

  constructor(
    private readonly ttlMs = SSO_CODE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Stores the result under a fresh random code and returns the code. */
  put(result: SignInResult): string {
    const t = this.now();
    for (const [code, entry] of this.codes) if (entry.expiresAt <= t) this.codes.delete(code);
    const code = randomBytes(32).toString('base64url');
    this.codes.set(code, { result, expiresAt: t + this.ttlMs });
    return code;
  }

  /** The result for `code` exactly once, or null if it is unknown, used or expired. */
  take(code: string): SignInResult | null {
    const entry = this.codes.get(code);
    if (!entry) return null;
    this.codes.delete(code);
    return entry.expiresAt > this.now() ? entry.result : null;
  }
}

/** Constant-time string comparison (both sides hashed first, so lengths never leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

const exchangeBody = z.object({ code: z.string().min(1).max(200) });

const SUCCESS_PATH = '/sso';
const FAILURE_PATH = '/login?sso=failed';

function header(req: FastifyRequest, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === 'string' ? v : undefined;
}

export async function ssoRoutes(app: FastifyInstance): Promise<void> {
  const { SSO_OWNER_USERNAME: ownerUsername, SSO_PROXY_SECRET: proxySecret } = app.config;
  const enabled = Boolean(ownerUsername && proxySecret);
  const { APP_URL: appUrl, SSO_URL: ssoUrl } = app.config;
  const crossDomain = Boolean(appUrl && ssoUrl);
  const codes = new SsoCodeStore();
  // Same limits as password sign-in (10 failures per 15 minutes), keyed by IP only.
  const limiter = new LoginRateLimiter();
  const notFound = () => new DomainError('NOT_FOUND', 404, 'SSO sign-in is not enabled');

  /** `url`: where sign-in starts, given only to the app on APP_URL. */
  app.get('/api/auth/sso/enabled', async (req) =>
    enabled && crossDomain && req.headers.host === new URL(appUrl!).host ? { enabled, url: `${ssoUrl}/api/auth/sso?app=1` } : { enabled },
  );

  // No HEAD twin: a HEAD request must never open a session.
  app.get('/api/auth/sso', { exposeHeadRoute: false }, async (req, reply) => {
    if (!enabled) throw notFound();
    reply.header('cache-control', 'no-store');
    const base = crossDomain && (req.query as { app?: unknown }).app === '1' ? appUrl! : '';
    const limitKey = `sso|${req.ip}`;
    const fail = (reason: string) => {
      // The reason goes to the log only; the browser learns nothing beyond "failed".
      req.log.warn({ reason, ip: req.ip }, 'SSO sign-in refused');
      return reply.redirect(`${base}${FAILURE_PATH}`, 302);
    };
    // Only a top-level navigation may sign in: an <img>, fetch or prefetch on a sibling
    // *.urjaai.in site (the SSO cookie is same-site) must not mint sessions. Every current
    // browser sends both headers over HTTPS.
    if (header(req, 'sec-fetch-mode') !== 'navigate' || header(req, 'sec-fetch-dest') !== 'document') {
      return fail('not a top-level navigation (Sec-Fetch-Mode/Dest)');
    }
    if (!limiter.tryReserve(limitKey)) return fail('rate limited');

    const secret = header(req, 'x-sso-secret');
    if (!secret || !safeEqual(secret, proxySecret!)) return fail('missing or wrong X-SSO-Secret');
    if (header(req, 'x-sso-role') !== 'owner') return fail('X-SSO-Role is not owner');
    const ssoUser = header(req, 'x-sso-user');
    if (!ssoUser || ssoUser !== ownerUsername) return fail('X-SSO-User is not SSO_OWNER_USERNAME');

    const [user] = await app.db
      .select()
      .from(users)
      .where(and(eq(users.ssoUsername, ssoUser), eq(users.role, 'owner'), eq(users.active, true)));
    if (!user) return fail(`no active owner is linked to SSO user ${ssoUser} (run link-sso-owner)`);

    limiter.release(limitKey);
    const device = `SSO (${(header(req, 'user-agent') ?? 'unknown').slice(0, 180)})`;
    const result = await startSession(app, user, { device, ip: req.ip }, (sessionId) => ({
      actor: { id: user.id, role: user.role },
      action: 'auth.sso_login',
      entity: 'users',
      entityId: user.id,
      after: { ssoUsername: ssoUser, sessionId },
      ip: req.ip,
      device,
    }));
    return reply.redirect(`${base}${SUCCESS_PATH}#code=${codes.put(result)}`, 302);
  });

  /** Swaps a code from GET /api/auth/sso for its token pair, once. */
  app.post('/api/auth/sso/exchange', async (req) => {
    if (!enabled) throw notFound();
    const { code } = exchangeBody.parse(req.body);
    const result = codes.take(code);
    if (!result) throw new DomainError('INVALID_CODE', 401, 'This sign-in link has expired or was already used');
    return result;
  });
}
