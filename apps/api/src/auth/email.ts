import { randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { auditContext, writeAudit } from '../audit/audit.js';
import { users } from '../db/schema/identity.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import type { Mail } from '../mail.js';
import { emailSchema, publicUser } from '../masters/users.js';
import { verifyPassword } from './password.js';
import { LoginRateLimiter } from './rate-limit.js';
import { startSession } from './session.js';
import { safeEqual } from './sso.js';
import { verifyTotp } from './totp.js';

/**
 * Sign-in with a 6-digit code sent by email, for every active user who has an email, the SSO
 * owner included. Off unless the SMTP_* settings are set.
 *
 * POST /api/auth/email/code answers with a random request id and mails the code; the code works
 * only together with that id. So nobody else's requests or guesses can use up a person's code,
 * and a guesser gets MAX_TRIES per code they had sent, within the sending limits below. The
 * answer is the same whether or not the email belongs to a user.
 *
 * My account sets the email the same way: it is saved only once a code sent to it comes back.
 */

export const EMAIL_CODE_TTL_MS = 10 * 60_000;
export const MAX_TRIES = 5;

interface Pending<T> {
  code: string;
  data: T;
  tries: number;
  expiresAt: number;
}

/** Codes waiting to be typed in, by request id, in memory (one API process in R1). */
export class EmailCodeStore<T> {
  private readonly pending = new Map<string, Pending<T>>();

  constructor(
    private readonly ttlMs = EMAIL_CODE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  create(data: T): { requestId: string; code: string } {
    const t = this.now();
    for (const [id, p] of this.pending) if (p.expiresAt <= t) this.pending.delete(id);
    const requestId = randomBytes(32).toString('base64url');
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    this.pending.set(requestId, { code, data, tries: 0, expiresAt: t + this.ttlMs });
    return { requestId, code };
  }

  /**
   * The data behind a right code, or null. Every call counts as a try, and the code stays usable
   * until `remove` (sign-in may still need the authenticator code) or until the tries run out.
   */
  check(requestId: string, code: string): T | null {
    const p = this.pending.get(requestId);
    if (!p) return null;
    if (p.expiresAt <= this.now() || p.tries >= MAX_TRIES) {
      this.pending.delete(requestId);
      return null;
    }
    p.tries += 1;
    return safeEqual(p.code, code) ? p.data : null;
  }

  /** Uses the code up. False when a request running at the same time already did. */
  remove(requestId: string): boolean {
    return this.pending.delete(requestId);
  }
}

const codeField = z
  .string()
  .transform((s) => s.replace(/\s/g, ''))
  .pipe(z.string().regex(/^\d{6}$/, 'Enter the 6 digits from the email'));
const requestIdField = z.string().min(1).max(100);

const codeBody = z.object({ email: emailSchema });
const verifyBody = z.object({
  requestId: requestIdField,
  code: codeField,
  totp: z.string().trim().max(10).optional(),
  device: z.string().trim().min(1).max(200),
});
const changeBody = z.object({ email: emailSchema, password: z.string().max(200).optional() });
const confirmBody = z.object({ requestId: requestIdField, code: codeField });

const BAD_CODE = 'This code is not right or has expired. Check the newest email, or ask for a new code.';
const tooMany = () => new DomainError('RATE_LIMITED', 429, 'Too many codes asked for. Wait 15 minutes, then try again.');

function codeMail(to: string, code: string, purpose: 'sign-in' | 'email'): Mail {
  const [subject, lead] =
    purpose === 'sign-in'
      ? [`${code} is your Aghora ERP sign-in code`, 'Your code to sign in to the Aghora Buildcon ERP:']
      : [`${code} is your Aghora ERP code`, 'Your code to use this email for signing in to the Aghora Buildcon ERP:'];
  const foot = 'It works once, for 10 minutes. Do not share it with anyone. If you did not ask for it, ignore this email.';
  return {
    to,
    subject,
    text: `${lead}\n\n${code}\n\n${foot}\n`,
    html:
      `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#0f172a;max-width:440px">` +
      `<p>${lead}</p><p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:20px 0">${code}</p>` +
      `<p style="color:#64748b;font-size:13px">${foot}</p></div>`,
  };
}

function changedMail(to: string): Mail {
  const text =
    'The email for signing in to your Aghora Buildcon ERP account was changed, so this address no longer works for it. ' +
    'If you did not do this, tell the owner straight away.';
  return { to, subject: 'Your Aghora ERP sign-in email was changed', text: `${text}\n`, html: `<p>${text}</p>` };
}

export async function emailAuthRoutes(app: FastifyInstance): Promise<void> {
  const signIns = new EmailCodeStore<{ userId: string | null; email: string }>();
  const changes = new EmailCodeStore<{ userId: string; email: string }>();
  // Sending limits. Per address, over a day too, so an inbox cannot be flooded and codes for one
  // account cannot be guessed at for long.
  const perIp = new LoginRateLimiter(20);
  const perEmail = new LoginRateLimiter(5);
  const perEmailDaily = new LoginRateLimiter(20, 24 * 60 * 60_000);
  const passwordTries = new LoginRateLimiter();

  function requireMailer() {
    if (!app.mailer) throw new DomainError('NOT_FOUND', 404, 'Email sign-in is not enabled');
    return app.mailer;
  }

  function reserveSend(req: FastifyRequest, email: string): void {
    if (!perIp.tryReserve(req.ip) || !perEmail.tryReserve(email) || !perEmailDaily.tryReserve(email)) throw tooMany();
  }

  app.get('/api/auth/email/enabled', async () => ({ enabled: app.mailer !== null }));

  app.post('/api/auth/email/code', async (req) => {
    const mailer = requireMailer();
    const { email } = codeBody.parse(req.body);
    reserveSend(req, email);
    // Emails saved before they were lower-cased may differ only in case: two matches sign nobody in.
    const found = await app.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(sql`lower(${users.email})`, email), eq(users.active, true)));
    const user = found.length === 1 ? found[0]! : null;
    const { requestId, code } = signIns.create({ userId: user?.id ?? null, email });
    if (user) {
      // Not awaited: a slower answer would tell that the email belongs to a user.
      mailer(codeMail(email, code, 'sign-in')).catch((err: unknown) => req.log.error({ err }, 'Sign-in email not sent'));
    }
    return { requestId };
  });

  app.post('/api/auth/email/verify', async (req) => {
    requireMailer();
    const body = verifyBody.parse(req.body);
    const badCode = () => new DomainError('INVALID_CODE', 401, BAD_CODE);
    const pending = signIns.check(body.requestId, body.code);
    if (!pending?.userId) throw badCode();
    const [user] = await app.db.select().from(users).where(eq(users.id, pending.userId));
    // The account may have been deactivated or given another email since the code was sent.
    if (!user?.active || user.email?.toLowerCase() !== pending.email) throw badCode();

    if (user.totpEnabled && user.totpSecret) {
      if (!body.totp) throw new DomainError('TOTP_REQUIRED', 401, 'Enter the code from your authenticator app');
      if (!verifyTotp(user.totpSecret, body.totp)) {
        throw new DomainError('TOTP_INVALID', 401, 'The authenticator code is not valid');
      }
    }
    if (!signIns.remove(body.requestId)) throw badCode();

    return startSession(app, user, { device: body.device, ip: req.ip }, (sessionId) => ({
      actor: { id: user.id, role: user.role },
      action: 'auth.email_login',
      entity: 'users',
      entityId: user.id,
      after: { email: pending.email, sessionId },
      ip: req.ip,
      device: body.device,
    }));
  });

  /**
   * Sends a code to the email the caller wants to sign in with. A user with an ERP password must
   * give it, so a stolen access token alone cannot add a way in; an SSO owner has none to give.
   */
  app.post('/api/auth/email/change', { preHandler: app.authenticate }, async (req) => {
    const mailer = requireMailer();
    const { email, password } = changeBody.parse(req.body);
    const [user] = await app.db.select().from(users).where(eq(users.id, req.user.id));
    if (user!.ssoUsername === null) {
      if (!passwordTries.tryReserve(user!.id)) {
        throw new DomainError('RATE_LIMITED', 429, 'Too many attempts; try again in 15 minutes');
      }
      if (!password || !(await verifyPassword(user!.passwordHash, password))) {
        throw new DomainError('INVALID_CREDENTIALS', 401, 'Your password is not correct');
      }
      passwordTries.release(user!.id);
    }
    reserveSend(req, email);
    const { requestId, code } = changes.create({ userId: user!.id, email });
    try {
      await mailer(codeMail(email, code, 'email'));
    } catch (err) {
      req.log.error({ err }, 'Email code not sent');
      throw new DomainError('EMAIL_NOT_SENT', 502, 'The code could not be sent. Check the email address and try again.');
    }
    return { requestId };
  });

  app.post('/api/auth/email/confirm', { preHandler: app.authenticate }, async (req) => {
    const mailer = requireMailer();
    const { requestId, code } = confirmBody.parse(req.body);
    const pending = changes.check(requestId, code);
    // 400, not 401: the web app reads a 401 as "signed out".
    if (!pending || pending.userId !== req.user.id || !changes.remove(requestId)) {
      throw new DomainError('INVALID_CODE', 400, BAD_CODE);
    }
    const taken = () => new DomainError('EMAIL_TAKEN', 409, 'A user with this email already exists');
    try {
      const { before, after } = await app.db.transaction(async (tx) => {
        const same = await tx.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, pending.email));
        if (same.some((u) => u.id !== req.user.id)) throw taken();
        const [old] = await tx.select().from(users).where(eq(users.id, req.user.id)).for('no key update');
        const [row] = await tx.update(users).set({ email: pending.email }).where(eq(users.id, req.user.id)).returning();
        const view = publicUser(row!);
        await writeAudit(tx, {
          ...auditContext(req),
          action: 'user.email_changed',
          entity: 'users',
          entityId: row!.id,
          before: publicUser(old!),
          after: view,
        });
        return { before: old!, after: view };
      });
      if (before.email && before.email.toLowerCase() !== pending.email) {
        mailer(changedMail(before.email)).catch((err: unknown) => req.log.error({ err }, 'Email change notice not sent'));
      }
      return after;
    } catch (err) {
      throw isUniqueViolation(err, 'users_email_unique') ? taken() : err;
    }
  });
}
