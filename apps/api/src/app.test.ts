import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
