import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { seed } from './db/seed.js';
import { sessions, users } from './db/schema/identity.js';
import { testApp } from './test/helpers.js';

describe('GET /api/health', () => {
  let ctx: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    ctx = await testApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('returns ok and db true', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, db: true });
  });
});

describe('client IP behind a reverse proxy', () => {
  const OWNER = { phone: '9800000001', password: 'owner-pass-1' };

  async function loginIp(ctx: Awaited<ReturnType<typeof testApp>>): Promise<string | null> {
    await seed(ctx.db, { ownerPhone: OWNER.phone, ownerPassword: OWNER.password });
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': '203.0.113.7' },
      payload: { ...OWNER, device: 'vitest' },
    });
    expect(res.statusCode).toBe(200);
    const [owner] = await ctx.db.select().from(users).where(eq(users.phone, OWNER.phone));
    const [session] = await ctx.db.select().from(sessions).where(eq(sessions.userId, owner!.id));
    return session!.ip;
  }

  it('ignores X-Forwarded-For unless TRUST_PROXY is set', async () => {
    const ctx = await testApp();
    try {
      expect(await loginIp(ctx)).toBe('127.0.0.1');
    } finally {
      await ctx.close();
    }
  });

  it('takes the client IP from X-Forwarded-For when the proxy is trusted', async () => {
    const ctx = await testApp({ TRUST_PROXY: true });
    try {
      expect(await loginIp(ctx)).toBe('203.0.113.7');
    } finally {
      await ctx.close();
    }
  });
});
