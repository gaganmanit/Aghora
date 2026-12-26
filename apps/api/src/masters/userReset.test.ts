import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { voucherWorld, call, type VoucherWorld } from '../test/fixtures.js';

/** Pass 11, 4.3 (research R3, U4): edit a user and reset a password. */
let w: VoucherWorld;

beforeAll(async () => {
  w = await voucherWorld();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

const login = (phone: string, password: string) =>
  w.app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, password, device: 'vitest' } });
const refresh = (refreshToken: string) => w.app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken } });

describe('reset a password', () => {
  it('after a reset the old password fails, the new one works and old sign-ins end', async () => {
    const u = await w.newUser('9800000060', 'supervisor');
    const old = (await login('9800000060', 'user-pass-123')).json();
    const res = await call(w.app, w.owner, 'PATCH', `/api/users/${u.id}`, { password: 'new-pass-456' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await login('9800000060', 'user-pass-123')).statusCode).toBe(401);
    expect((await login('9800000060', 'new-pass-456')).statusCode).toBe(200);
    expect((await refresh(old.refreshToken)).statusCode).toBe(401);
  });

  it('the audit holds no password', async () => {
    const u = await w.newUser('9800000061', 'supervisor');
    await call(w.app, w.owner, 'PATCH', `/api/users/${u.id}`, { password: 'secret-new-789' });
    const [hash] = await w.db.select({ h: users.passwordHash }).from(users).where(eq(users.id, u.id));
    const rows = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'users'), eq(auditLog.entityId, u.id)));
    const json = JSON.stringify(rows);
    expect(json).not.toContain('secret-new-789');
    expect(json).not.toContain(hash!.h);
    expect(json).toContain('"passwordChanged":true');
  });

  it('a phone change ends sign-ins', async () => {
    const u = await w.newUser('9800000062', 'supervisor');
    const old = (await login('9800000062', 'user-pass-123')).json();
    const res = await call(w.app, w.owner, 'PATCH', `/api/users/${u.id}`, { phone: '+91 98000 00063' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().phone).toBe('9800000063');
    expect((await refresh(old.refreshToken)).statusCode).toBe(401);
    expect((await login('9800000063', 'user-pass-123')).statusCode).toBe(200);
    // A name change alone keeps the sign-ins.
    const now = (await login('9800000063', 'user-pass-123')).json();
    await call(w.app, w.owner, 'PATCH', `/api/users/${u.id}`, { name: 'Ravi K (fictional)' });
    expect((await refresh(now.refreshToken)).statusCode).toBe(200);
  });

  it('without users.manage: 403', async () => {
    const u = await w.newUser('9800000064', 'supervisor');
    for (const who of [w.manager, w.accountant, w.supervisor]) {
      const res = await call(w.app, who, 'PATCH', `/api/users/${u.id}`, { password: 'new-pass-456' });
      expect(res.statusCode).toBe(403);
    }
  });
});
