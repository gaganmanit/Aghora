import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { testApp } from '../test/helpers.js';
import { seed } from '../db/seed.js';

/** Pass 11, 4.1 (research R1, U9): a phone saved with +91 signs in with the ten digits, and the other way round. */
let ctx: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
let ownerToken: string;

function login(phone: string, password: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, password, device: 'vitest' } });
}

function addUser(phone: string, name = 'Site person') {
  return app.inject({
    method: 'POST',
    url: '/api/users',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name, phone, password: 'user-pass-123', role: 'supervisor' },
  });
}

beforeAll(async () => {
  ctx = await testApp();
  app = ctx.app;
  await seed(ctx.db, { ownerPhone: '9800000001', ownerPassword: 'owner-pass-1' });
  ownerToken = (await login('9800000001', 'owner-pass-1')).json().accessToken;
});
afterAll(async () => {
  await ctx?.close();
});

describe('ten-digit phones', () => {
  it('created as +919800000000 signs in with 9800000000 and with +91', async () => {
    const res = await addUser('+919800000000');
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().phone).toBe('9800000000');
    expect((await login('9800000000', 'user-pass-123')).statusCode).toBe(200);
    expect((await login('+919800000000', 'user-pass-123')).statusCode).toBe(200);
    expect((await login('+91 98000 00000', 'user-pass-123')).statusCode).toBe(200);
    expect((await login('09800000000', 'user-pass-123')).statusCode).toBe(200);
  });

  it('two users differing only by +91 are refused', async () => {
    const first = await addUser('9800000010');
    expect(first.statusCode, first.body).toBe(201);
    const second = await addUser('+919800000010', 'Another person');
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('PHONE_TAKEN');
    // An edit to the same ten digits is refused the same way.
    const other = await addUser('9800000011', 'Third person');
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/users/${other.json().id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { phone: '0 98000 00010' },
    });
    expect(patch.statusCode).toBe(409);
    expect(patch.json().code).toBe('PHONE_TAKEN');
  });

  it('a foreign number keeps its code', async () => {
    const res = await addUser('+447700900123', 'Abroad');
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().phone).toBe('+447700900123');
    expect((await login('+447700900123', 'user-pass-123')).statusCode).toBe(200);
  });

  it('review M-6: of a pair left clashing by 0128, the one saved with +91 still signs in as saved', async () => {
    // As 0128 leaves them: A saved as ten digits, B as +91 and the same digits, each with a password.
    const a = await addUser('9800000003', 'Clash A');
    expect(a.statusCode, a.body).toBe(201);
    const b = await addUser('9800000004', 'Clash B');
    expect(b.statusCode, b.body).toBe(201);
    const { users } = await import('../db/schema/identity.js');
    const { eq } = await import('drizzle-orm');
    const { hashPassword } = await import('./password.js');
    await ctx.db.update(users).set({ phone: '+919800000003', passwordHash: await hashPassword('b-pass-12345') }).where(eq(users.id, b.json().id));
    const asB = await login('+919800000003', 'b-pass-12345');
    expect(asB.statusCode, asB.body).toBe(200);
    expect(asB.json().user.id).toBe(b.json().id);
    // A still signs in with A's password, and a wrong password is refused for both.
    expect((await login('+919800000003', 'user-pass-123')).json().user.id).toBe(a.json().id);
    expect((await login('+919800000003', 'wrong-pass-1')).statusCode).toBe(401);
  });
});
