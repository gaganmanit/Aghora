import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { decodeJwt, SignJWT } from 'jose';
import * as OTPAuth from 'otpauth';
import type { FastifyInstance } from 'fastify';
import { testApp } from '../test/helpers.js';
import { seed } from '../db/seed.js';
import { auditLog } from '../db/schema/documents.js';
import { sessions, users } from '../db/schema/identity.js';
import type { Role } from '../db/schema/identity.js';
import type { Db } from '../db/client.js';
import { DomainError } from '../errors.js';
import { hashPassword } from './password.js';
import { assertProjectAccess } from './guard.js';
import { LoginRateLimiter } from './rate-limit.js';

const OWNER = { phone: '9800000001', password: 'owner-pass-1' };
const GENERIC = { code: 'INVALID_CREDENTIALS', message: 'Invalid phone or password' };

let ctx: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  ctx = await testApp();
  app = ctx.app;
  db = ctx.db;
  await seed(db, { ownerPhone: OWNER.phone, ownerPassword: OWNER.password });
});

afterAll(async () => {
  await ctx.close();
});

async function addUser(phone: string, role: Role, password = 'secret-pass-1', active = true) {
  const [u] = await db
    .insert(users)
    .values({ name: `${role} ${phone}`, phone, role, active, passwordHash: await hashPassword(password) })
    .returning();
  return u!;
}

function login(body: Record<string, unknown>, remoteAddress = '127.0.0.1') {
  return app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { device: 'vitest', ...body },
    remoteAddress,
  });
}

function refresh(refreshToken: string) {
  return app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken } });
}

function me(accessToken: string) {
  return app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${accessToken}` } });
}

describe('POST /api/auth/login', () => {
  it('returns tokens and the user for a correct phone and password', async () => {
    const res = await login(OWNER);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.user).toMatchObject({ phone: OWNER.phone, role: 'owner', active: true, totpEnabled: false });
    expect(body.user).not.toHaveProperty('passwordHash');
    expect(body.user).not.toHaveProperty('totpSecret');
    expect(body.refreshToken).toMatch(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);

    const claims = decodeJwt(body.accessToken);
    expect(claims).toMatchObject({ sub: body.user.id, role: 'owner' });
    expect(claims.exp! - claims.iat!).toBe(15 * 60);

    const [session] = await db.select().from(sessions).where(eq(sessions.id, body.refreshToken.split('.')[0]));
    expect(session).toMatchObject({ userId: body.user.id, device: 'vitest', revokedAt: null });
    expect(session!.refreshHash).toMatch(/^\$argon2id\$/);
    const days = (session!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
  });

  it('rejects a wrong password and an unknown phone with the same 401', async () => {
    const wrong = await login({ phone: OWNER.phone, password: 'nope-nope' });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual(GENERIC);
    const unknown = await login({ phone: '9899999999', password: 'whatever1' });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(GENERIC);
  });

  it('rejects an inactive user with the same 401 even with the right password', async () => {
    await addUser('9800000050', 'manager', 'manager-pass-1', false);
    const res = await login({ phone: '9800000050', password: 'manager-pass-1' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(GENERIC);
  });

  it('returns 400 VALIDATION with field errors for a malformed body', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone: OWNER.phone } });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.code).toBe('VALIDATION');
    expect(Object.keys(body.fields)).toEqual(expect.arrayContaining(['password', 'device']));
  });

  it('blocks a phone+IP after 10 failed attempts in 15 minutes', async () => {
    const phone = '9800000060';
    await addUser(phone, 'manager', 'right-pass-1');
    for (let i = 0; i < 10; i++) {
      const res = await login({ phone, password: 'wrong-pass' }, '10.9.9.9');
      expect(res.statusCode).toBe(401);
    }
    const blocked = await login({ phone, password: 'right-pass-1' }, '10.9.9.9');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().code).toBe('RATE_LIMITED');
    // Another IP for the same phone is a different bucket.
    const elsewhere = await login({ phone, password: 'right-pass-1' }, '10.9.9.10');
    expect(elsewhere.statusCode).toBe(200);
  });

  it('caps concurrent wrong-password attempts at 10 per phone+IP', async () => {
    const phone = '9800000061';
    await addUser(phone, 'manager', 'right-pass-1');
    const results = await Promise.all(
      Array.from({ length: 20 }, () => login({ phone, password: 'wrong-pass' }, '10.8.8.8')),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(10);
    const limited = results.filter((r) => r.statusCode === 429);
    expect(limited).toHaveLength(10);
    for (const r of limited) expect(r.json().code).toBe('RATE_LIMITED');
  });

  it('does not count successful logins against the limit', async () => {
    const phone = '9800000062';
    await addUser(phone, 'manager', 'right-pass-1');
    for (let i = 0; i < 15; i++) {
      const res = await login({ phone, password: 'right-pass-1' }, '10.7.7.7');
      expect(res.statusCode).toBe(200);
    }
  });
});

describe('LoginRateLimiter', () => {
  it('allows 10 attempts per key per 15 minutes, then frees up as old attempts age out', () => {
    let now = 0;
    const limiter = new LoginRateLimiter(10, 15 * 60_000, () => now);
    for (let i = 0; i < 10; i++) {
      expect(limiter.tryReserve('k')).toBe(true);
      now += 1000;
    }
    expect(limiter.tryReserve('k')).toBe(false);
    expect(limiter.tryReserve('other')).toBe(true);
    now = 15 * 60_000; // the first attempt (t=0) has aged out
    expect(limiter.tryReserve('k')).toBe(true);
    expect(limiter.tryReserve('k')).toBe(false);
    limiter.release('k'); // a successful login gives its slot back
    expect(limiter.tryReserve('k')).toBe(true);
  });
});

describe('GET /api/me', () => {
  it('returns the signed-in user with project ids', async () => {
    const { accessToken, user } = (await login(OWNER)).json();
    const res = await me(accessToken);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: user.id, role: 'owner', projectIds: [] });
  });

  it('401 UNAUTHENTICATED without a token or with a bad one', async () => {
    const none = await app.inject({ method: 'GET', url: '/api/me' });
    expect(none.statusCode).toBe(401);
    expect(none.json().code).toBe('UNAUTHENTICATED');
    const bad = await me('not.a.jwt');
    expect(bad.statusCode).toBe(401);
    expect(bad.json().code).toBe('UNAUTHENTICATED');
  });

  it('rejects the access token of a user who has since been deactivated', async () => {
    await addUser('9800000051', 'manager', 'manager-pass-2');
    const { accessToken } = (await login({ phone: '9800000051', password: 'manager-pass-2' })).json();
    expect((await me(accessToken)).statusCode).toBe(200);
    await db.update(users).set({ active: false }).where(eq(users.phone, '9800000051'));
    const res = await me(accessToken);
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('UNAUTHENTICATED');
  });
});

describe('POST /api/auth/refresh', () => {
  it('rotates the refresh token; reusing a rotated token revokes the whole session', async () => {
    const first = (await login(OWNER)).json();
    const r1 = await refresh(first.refreshToken);
    expect(r1.statusCode).toBe(200);
    const second = r1.json();
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.refreshToken.split('.')[0]).toBe(first.refreshToken.split('.')[0]);
    expect((await me(second.accessToken)).statusCode).toBe(200);

    const r2 = await refresh(second.refreshToken);
    expect(r2.statusCode).toBe(200);
    const third = r2.json();

    // Replaying an old token: theft detected, session revoked.
    const replay = await refresh(first.refreshToken);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().code).toBe('SESSION_REVOKED');
    // ...so even the newest token no longer works.
    const after = await refresh(third.refreshToken);
    expect(after.statusCode).toBe(401);
    expect(after.json().code).toBe('SESSION_REVOKED');
    const [s] = await db.select().from(sessions).where(eq(sessions.id, first.refreshToken.split('.')[0]));
    expect(s!.revokedAt).toBeInstanceOf(Date);
  });

  it('401 INVALID_TOKEN for a malformed or unknown token', async () => {
    for (const t of ['garbage', '00000000-0000-0000-0000-000000000000.abc']) {
      const res = await refresh(t);
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_TOKEN');
    }
  });

  it('401 SESSION_EXPIRED once the session has expired', async () => {
    const { refreshToken } = (await login(OWNER)).json();
    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, refreshToken.split('.')[0]));
    const res = await refresh(refreshToken);
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('SESSION_EXPIRED');
  });
});

describe('POST /api/auth/logout', () => {
  it('revokes the session of the given refresh token', async () => {
    const { refreshToken } = (await login(OWNER)).json();
    const res = await app.inject({ method: 'POST', url: '/api/auth/logout', payload: { refreshToken } });
    expect(res.statusCode).toBe(204);
    const r = await refresh(refreshToken);
    expect(r.statusCode).toBe(401);
    expect(r.json().code).toBe('SESSION_REVOKED');
  });
});

describe('TOTP', () => {
  const ACC = { phone: '9800000070', password: 'accountant-pass-1' };

  it('accountant with TOTP enabled cannot log in without a valid code', async () => {
    await addUser(ACC.phone, 'accountant', ACC.password);
    const { accessToken } = (await login(ACC)).json();
    const auth = { authorization: `Bearer ${accessToken}` };

    const setup = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: auth });
    expect(setup.statusCode).toBe(200);
    const { secret, otpauthUrl } = setup.json();
    expect(secret).toMatch(/^[A-Z2-7]+=*$/);
    expect(otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });

    // Pending (not yet enabled): login still works without a code.
    expect((await login(ACC)).statusCode).toBe(200);

    const wrongEnable = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/enable',
      headers: auth,
      payload: { code: wrongCode(totp), password: ACC.password },
    });
    expect(wrongEnable.statusCode).toBe(400);
    expect(wrongEnable.json().code).toBe('TOTP_INVALID');

    for (const payload of [{ code: totp.generate() }, { code: totp.generate(), password: 'wrong-wrong' }]) {
      const bad = await app.inject({ method: 'POST', url: '/api/auth/totp/enable', headers: auth, payload });
      expect(bad.statusCode).toBe(payload.password ? 401 : 400);
      if (payload.password) expect(bad.json().code).toBe('INVALID_CREDENTIALS');
    }

    const enable = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/enable',
      headers: auth,
      payload: { code: totp.generate(), password: ACC.password },
    });
    expect(enable.statusCode).toBe(200);
    expect(enable.json()).toMatchObject({ totpEnabled: true });

    const noCode = await login(ACC);
    expect(noCode.statusCode).toBe(401);
    expect(noCode.json().code).toBe('TOTP_REQUIRED');

    const badCode = await login({ ...ACC, totp: wrongCode(totp) });
    expect(badCode.statusCode).toBe(401);
    expect(badCode.json().code).toBe('TOTP_INVALID');

    // A wrong password never reveals that TOTP is on.
    const wrongPw = await login({ phone: ACC.phone, password: 'nope-nope' });
    expect(wrongPw.json()).toEqual(GENERIC);

    const ok = await login({ ...ACC, totp: totp.generate() });
    expect(ok.statusCode).toBe(200);

    // Setup cannot silently replace an enabled secret.
    const again = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: auth });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('TOTP_ALREADY_ENABLED');

    // Turning it off needs the password and a valid code.
    const disable = (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/auth/totp/disable', headers: auth, payload });
    expect((await disable({ code: totp.generate(), password: 'wrong-wrong' })).json().code).toBe('INVALID_CREDENTIALS');
    expect((await disable({ code: wrongCode(totp), password: ACC.password })).json().code).toBe('TOTP_INVALID');
    const off = await disable({ code: totp.generate(), password: ACC.password });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ totpEnabled: false });
    expect((await login(ACC)).statusCode).toBe(200);
    expect((await disable({ code: totp.generate(), password: ACC.password })).json().code).toBe('TOTP_NOT_ENABLED');
  });
});

describe('POST /api/auth/password', () => {
  const USER = { phone: '9800000080', password: 'old-password-1' };
  const NEW = 'new-password-2';

  it('rejects a wrong current password, a weak new one and a token whose session was revoked', async () => {
    await addUser(USER.phone, 'manager', USER.password);
    const a = (await login(USER)).json();
    const dead = (await login(USER)).json();
    const send = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/password',
        headers: { authorization: `Bearer ${a.accessToken}` },
        payload,
      });
    const wrong = await send({ currentPassword: 'nope-nope', newPassword: NEW});
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().code).toBe('INVALID_CREDENTIALS');
    const weak = await send({ currentPassword: USER.password, newPassword: 'short'});
    expect(weak.statusCode).toBe(400);
    // A token whose session was revoked (e.g. by a password change elsewhere) is not accepted as "current".
    await app.inject({ method: 'POST', url: '/api/auth/logout', payload: { refreshToken: dead.refreshToken } });
    const revoked = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { authorization: `Bearer ${dead.accessToken}` },
      payload: { currentPassword: USER.password, newPassword: NEW },
    });
    expect(revoked.statusCode).toBe(401);
    expect(revoked.json().code).toBe('SESSION_REVOKED');
    expect((await login(USER)).statusCode).toBe(200); // unchanged
    const anon = await app.inject({ method: 'POST', url: '/api/auth/password', payload: {} });
    expect(anon.statusCode).toBe(401);
  });

  it('changes the password, keeps this session, revokes the others and audits it', async () => {
    const u = await addUser('9800000081', 'manager', USER.password);
    const phone = '9800000081';
    const a = (await login({ phone, password: USER.password })).json();
    const b = (await login({ phone, password: USER.password })).json();
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { authorization: `Bearer ${a.accessToken}` },
      payload: { currentPassword: USER.password, newPassword: NEW},
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ revoked: 1 });

    expect((await refresh(a.refreshToken)).statusCode).toBe(200);
    const gone = await refresh(b.refreshToken);
    expect(gone.statusCode).toBe(401);
    expect(gone.json().code).toBe('SESSION_REVOKED');
    expect((await login({ phone, password: USER.password })).json()).toEqual(GENERIC);
    expect((await login({ phone, password: NEW })).statusCode).toBe(200);

    const rows = await db.select().from(auditLog).where(eq(auditLog.entityId, u.id));
    const row = rows.find((r) => r.action === 'user.password_changed');
    expect(row).toBeDefined();
    expect(JSON.stringify(row)).not.toContain(NEW);
  });
});

describe('assertProjectAccess', () => {
  const p1 = '11111111-1111-4111-8111-111111111111';
  const p2 = '22222222-2222-4222-8222-222222222222';

  it('limits supervisors to their assigned projects', () => {
    const sup = { id: 'u', role: 'supervisor' as const, projectIds: [p1] };
    expect(() => assertProjectAccess(sup, p1)).not.toThrow();
    try {
      assertProjectAccess(sup, p2);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(DomainError);
      expect(e).toMatchObject({ code: 'PROJECT_FORBIDDEN', status: 403 });
    }
  });

  it('does not limit other roles', () => {
    for (const role of ['owner', 'manager', 'accountant'] as const) {
      expect(() => assertProjectAccess({ id: 'u', role, projectIds: [] }, p2)).not.toThrow();
    }
  });

  it('rejects an access token without a session id, and carries sid through login and refresh', async () => {
    const u = await addUser('9800000082', 'manager', 'old-password-1');
    const a = (await login({ phone: '9800000082', password: 'old-password-1' })).json();
    expect(decodeJwt(a.accessToken).sid).toBe(a.refreshToken.split('.')[0]);
    const r = (await refresh(a.refreshToken)).json();
    expect(decodeJwt(r.accessToken).sid).toBe(a.refreshToken.split('.')[0]);
    const old = await new SignJWT({ role: 'manager' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(u.id)
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode(app.config.JWT_SECRET));
    const res = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${old}` } });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('UNAUTHENTICATED');
  });

  it('does not use up password attempts on state errors such as TOTP_NOT_ENABLED', async () => {
    await addUser('9800000083', 'manager', 'old-password-1');
    const a = (await login({ phone: '9800000083', password: 'old-password-1' })).json();
    for (let i = 0; i < 12; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/totp/disable',
        headers: { authorization: `Bearer ${a.accessToken}` },
        payload: { code: '123456', password: 'old-password-1' },
      });
      expect(res.json().code).toBe('TOTP_NOT_ENABLED');
    }
  });
});

/** A 6-digit code that is not valid in the current ±1 step window. */
function wrongCode(totp: OTPAuth.TOTP): string {
  for (let n = 0; ; n++) {
    const c = String(n).padStart(6, '0');
    if (totp.validate({ token: c, window: 1 }) === null) return c;
  }
}
