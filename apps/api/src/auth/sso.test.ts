import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import type { FastifyInstance } from 'fastify';
import { linkSsoOwner } from '../admin/commands.js';
import type { Db } from '../db/client.js';
import { auditLog } from '../db/schema/documents.js';
import { sessions, users } from '../db/schema/identity.js';
import { seed } from '../db/seed.js';
import { testApp } from '../test/helpers.js';
import { hashPassword } from './password.js';
import type { SignInResult } from './session.js';
import { safeEqual, SsoCodeStore } from './sso.js';

const SECRET = 'sso-proxy-secret-sso-proxy-secret-0123';
const OWNER = { phone: '9800000001', password: 'owner-pass-1' };
const FAILED = '/login?sso=failed';
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
const GOOD = { ...NAV, 'x-sso-secret': SECRET, 'x-sso-user': 'gagan', 'x-sso-role': 'owner' };

let ctx: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
let db: Db;
let ownerId: string;
let ip = 0;

beforeAll(async () => {
  ctx = await testApp({ SSO_OWNER_USERNAME: 'gagan', SSO_PROXY_SECRET: SECRET });
  app = ctx.app;
  db = ctx.db;
  await seed(db, { ownerPhone: OWNER.phone, ownerPassword: OWNER.password });
  ownerId = (await linkSsoOwner(db, { ssoUsername: 'gagan', name: 'Gaggan' })).id;
});

afterAll(async () => {
  await ctx.close();
});

/** Each call from its own address unless given one, so the rate limiter stays out of the way. */
function sso(headers: Record<string, string>, remoteAddress = `10.1.0.${++ip}`) {
  return app.inject({ method: 'GET', url: '/api/auth/sso', headers: { 'user-agent': 'vitest-browser', ...headers }, remoteAddress });
}

function exchange(code: string) {
  return app.inject({ method: 'POST', url: '/api/auth/sso/exchange', payload: { code } });
}

function codeOf(location: string | undefined): string {
  const m = /^\/sso#code=([A-Za-z0-9_-]{43})$/.exec(location ?? '');
  if (!m) throw new Error(`unexpected redirect ${location}`);
  return m[1]!;
}

async function sessionCount(userId: string): Promise<number> {
  return (await db.select().from(sessions).where(eq(sessions.userId, userId))).length;
}

describe('GET /api/auth/sso', () => {
  it('reports that SSO is enabled', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/sso/enabled' });
    expect(res.json()).toEqual({ enabled: true });
  });

  it('signs the linked owner in: 302 to /sso#code=..., the code gives the tokens once', async () => {
    const before = await sessionCount(ownerId);
    const res = await sso(GOOD);
    expect(res.statusCode).toBe(302);
    expect(res.headers['cache-control']).toBe('no-store');
    const code = codeOf(res.headers.location);
    expect(await sessionCount(ownerId)).toBe(before + 1);

    const first = await exchange(code);
    expect(first.statusCode).toBe(200);
    const body = first.json();
    expect(body.user).toMatchObject({ id: ownerId, role: 'owner', phone: null, ssoUsername: 'gagan', projectIds: [] });
    expect(body.refreshToken).toMatch(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    const claims = decodeJwt(body.accessToken);
    expect(claims).toMatchObject({ sub: ownerId, role: 'owner', sid: body.refreshToken.split('.')[0] });

    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${body.accessToken}` } });
    expect(me.json()).toMatchObject({ id: ownerId, ssoUsername: 'gagan' });
    const refreshed = await app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken: body.refreshToken } });
    expect(refreshed.statusCode).toBe(200);

    const [session] = await db.select().from(sessions).where(eq(sessions.id, body.refreshToken.split('.')[0]));
    expect(session!.device).toBe('SSO (vitest-browser)');

    const second = await exchange(code);
    expect(second.statusCode).toBe(401);
    expect(second.json()).toMatchObject({ code: 'INVALID_CODE' });
  });

  it('writes an auth.sso_login audit row', async () => {
    const res = await sso(GOOD, '10.9.9.9');
    const code = codeOf(res.headers.location);
    const { refreshToken } = (await exchange(code)).json();
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'auth.sso_login'));
    expect(rows.at(-1)).toMatchObject({
      actorId: ownerId,
      role: 'owner',
      entity: 'users',
      entityId: ownerId,
      ip: '10.9.9.9',
      after: { ssoUsername: 'gagan', sessionId: refreshToken.split('.')[0] },
    });
  });

  it.each([
    ['no secret', { ...NAV, 'x-sso-user': 'gagan', 'x-sso-role': 'owner' }],
    ['a wrong secret', { ...GOOD, 'x-sso-secret': `${SECRET}x` }],
    ['an empty secret', { ...GOOD, 'x-sso-secret': '' }],
    ['role user', { ...GOOD, 'x-sso-role': 'user' }],
    ['no role', { ...NAV, 'x-sso-secret': SECRET, 'x-sso-user': 'gagan' }],
    ['another SSO user', { ...GOOD, 'x-sso-user': 'someone' }],
    ['no SSO user', { ...NAV, 'x-sso-secret': SECRET, 'x-sso-role': 'owner' }],
  ])('refuses %s: redirect to /login?sso=failed, no session', async (_, headers) => {
    const before = await sessionCount(ownerId);
    const res = await sso(headers);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(FAILED);
    expect(res.body).not.toMatch(/secret|role|user/i);
    expect(await sessionCount(ownerId)).toBe(before);
  });

  it.each([
    ['no Sec-Fetch headers', {}],
    ['an image request', { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }],
    ['a fetch() call', { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }],
    ['a prefetch', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'empty' }],
    ['an iframe navigation', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }],
    ['only the mode', { 'sec-fetch-mode': 'navigate' }],
  ])('refuses %s even with valid SSO headers: no session', async (_, fetchMeta) => {
    const before = await sessionCount(ownerId);
    const { 'sec-fetch-mode': _m, 'sec-fetch-dest': _d, ...ssoHeaders } = GOOD;
    const res = await sso({ ...ssoHeaders, ...fetchMeta });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(FAILED);
    expect(await sessionCount(ownerId)).toBe(before);
  });

  it('does not answer HEAD (no session, no audit row)', async () => {
    const before = await sessionCount(ownerId);
    const res = await app.inject({ method: 'HEAD', url: '/api/auth/sso', headers: GOOD, remoteAddress: `10.1.0.${++ip}` });
    expect(res.statusCode).toBe(404);
    expect(await sessionCount(ownerId)).toBe(before);
  });

  it('refuses when the linked owner is inactive', async () => {
    await db.update(users).set({ active: false }).where(eq(users.id, ownerId));
    try {
      const res = await sso(GOOD);
      expect(res.headers.location).toBe(FAILED);
    } finally {
      await db.update(users).set({ active: true }).where(eq(users.id, ownerId));
    }
  });

  it('applies the sign-in rate limit per IP: after 10 failures even a correct request fails', async () => {
    const addr = '10.2.0.1';
    for (let i = 0; i < 10; i++) expect((await sso({ ...NAV }, addr)).headers.location).toBe(FAILED);
    expect((await sso(GOOD, addr)).headers.location).toBe(FAILED);
    expect((await sso(GOOD, '10.2.0.2')).headers.location).toMatch(/^\/sso#code=/);
  });

  it('exchange rejects an unknown code', async () => {
    const res = await exchange('not-a-real-code');
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 'INVALID_CODE' });
  });
});

describe('SSO-linked owner and password sign-in', () => {
  it('cannot sign in with a password, even if a phone and password are set on the row', async () => {
    await db
      .update(users)
      .set({ phone: '9800000077', passwordHash: await hashPassword('known-pass-1') })
      .where(eq(users.id, ownerId));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { phone: '9800000077', password: 'known-pass-1', device: 'vitest' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    } finally {
      await db.update(users).set({ phone: null }).where(eq(users.id, ownerId));
    }
  });

  it('phone sign-in of a normal user is unaffected', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { ...OWNER, device: 'vitest' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ phone: OWNER.phone, ssoUsername: null });
  });

  it('cannot change a password or set up TOTP (409 SSO_ACCOUNT)', async () => {
    const { accessToken } = (await exchange(codeOf((await sso(GOOD)).headers.location))).json();
    const auth = { authorization: `Bearer ${accessToken}` };
    for (const [url, payload] of [
      ['/api/auth/password', { currentPassword: 'whatever-1', newPassword: 'new-password-1' }],
      ['/api/auth/totp/setup', undefined],
      ['/api/auth/totp/enable', { code: '123456', password: 'whatever-1' }],
      ['/api/auth/totp/disable', { code: '123456', password: 'whatever-1' }],
    ] as const) {
      const res = await app.inject({ method: 'POST', url, headers: auth, payload });
      expect(res.statusCode, url).toBe(409);
      expect(res.json(), url).toMatchObject({ code: 'SSO_ACCOUNT' });
    }
  });

  it('the users list shows the SSO owner with no phone', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { ...OWNER, device: 'vitest' } });
    const res = await app.inject({
      method: 'GET',
      url: '/api/users',
      headers: { authorization: `Bearer ${login.json().accessToken}` },
    });
    expect(res.json()).toContainEqual(expect.objectContaining({ id: ownerId, phone: null, ssoUsername: 'gagan' }));
  });
});

describe('SSO disabled', () => {
  it.each([
    ['unset', {}],
    ['only the username', { SSO_OWNER_USERNAME: 'gagan' }],
    ['only the secret', { SSO_PROXY_SECRET: SECRET }],
  ])('with %s: /api/auth/sso and exchange are 404, enabled is false', async (_, overrides) => {
    const off = await testApp(overrides);
    try {
      await linkSsoOwner(off.db, { ssoUsername: 'gagan', name: 'Gaggan' });
      const res = await off.app.inject({ method: 'GET', url: '/api/auth/sso', headers: GOOD });
      expect(res.statusCode).toBe(404);
      expect(await off.db.select().from(sessions)).toEqual([]);
      const ex = await off.app.inject({ method: 'POST', url: '/api/auth/sso/exchange', payload: { code: 'x' } });
      expect(ex.statusCode).toBe(404);
      expect((await off.app.inject({ method: 'GET', url: '/api/auth/sso/enabled' })).json()).toEqual({ enabled: false });
    } finally {
      await off.close();
    }
  });
});

describe('SsoCodeStore', () => {
  const result = { accessToken: 'a', refreshToken: 'r' } as SignInResult;

  it('gives a result once and never after its 60 s', () => {
    let now = 1_000;
    const store = new SsoCodeStore(60_000, () => now);
    const a = store.put(result);
    const b = store.put(result);
    expect(a).not.toBe(b);
    expect(store.take(a)).toBe(result);
    expect(store.take(a)).toBeNull();
    now += 60_000;
    expect(store.take(b)).toBeNull();
  });
});

describe('safeEqual', () => {
  it('compares strings of any length', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });
});

describe('an ERP address outside the SSO domain', () => {
  const APP = 'https://erp.firm.example';
  let two: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    two = await testApp({ SSO_OWNER_USERNAME: 'gagan', SSO_PROXY_SECRET: SECRET, APP_URL: APP, SSO_URL: 'https://erp.sso.example' });
    await linkSsoOwner(two.db, { ssoUsername: 'gagan', name: 'Gaggan' });
  });
  afterAll(async () => two.close());
  const get = (url: string, headers: Record<string, string>) => two.app.inject({ method: 'GET', url, headers });

  it('names the sign-in address only on the new address', async () => {
    expect((await get('/api/auth/sso/enabled', { host: 'erp.firm.example' })).json()).toEqual({ enabled: true, url: 'https://erp.sso.example/api/auth/sso?app=1' });
    expect((await get('/api/auth/sso/enabled', { host: 'erp.sso.example' })).json()).toEqual({ enabled: true });
  });

  it('comes back to the new address with a code that signs the owner in', async () => {
    const res = await get('/api/auth/sso?app=1', GOOD);
    const [base, code] = String(res.headers.location).split('/sso#code=');
    expect(base).toBe(APP);
    const swap = await two.app.inject({ method: 'POST', url: '/api/auth/sso/exchange', headers: { host: 'erp.firm.example' }, payload: { code } });
    expect(swap.json().user).toMatchObject({ role: 'owner', ssoUsername: 'gagan' });
  });

  it('returns a refusal to the new address, and never to an address from the request', async () => {
    expect((await get('/api/auth/sso?app=1', NAV)).headers.location).toBe(`${APP}${FAILED}`);
    expect((await get('/api/auth/sso?app=https://evil.example', GOOD)).headers.location).toMatch(/^\/sso#code=/);
    expect((await get('/api/auth/sso', GOOD)).headers.location).toMatch(/^\/sso#code=/);
  });
});
