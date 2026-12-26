import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { testApp } from '../test/helpers.js';
import { seed } from '../db/seed.js';
import { users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { auditLog } from '../db/schema/documents.js';
import type { Db } from '../db/client.js';
import { hashPassword } from '../auth/password.js';

const OWNER = { phone: '9800000001', password: 'owner-pass-1' };

let ctx: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
let db: Db;
let ownerToken: string;
let ownerId: string;
let projectA: string;
let projectB: string;

beforeAll(async () => {
  ctx = await testApp();
  app = ctx.app;
  db = ctx.db;
  await seed(db, { ownerPhone: OWNER.phone, ownerPassword: OWNER.password });
  const body = (await login(OWNER.phone, OWNER.password)).json();
  ownerToken = body.accessToken;
  ownerId = body.user.id;
  const rows = await db
    .insert(projects)
    .values([
      { code: 'P-A', name: 'Site A', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' },
      { code: 'P-B', name: 'Site B', type: 'development', siteAddress: 'Indore', stateCode: '23' },
    ])
    .returning({ id: projects.id, code: projects.code });
  projectA = rows.find((r) => r.code === 'P-A')!.id;
  projectB = rows.find((r) => r.code === 'P-B')!.id;
});

afterAll(async () => {
  await ctx.close();
});

function login(phone: string, password: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, password, device: 'vitest' } });
}

function as(token: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

async function createUser(body: Record<string, unknown>) {
  const res = await as(ownerToken, 'POST', '/api/users', body);
  expect(res.statusCode).toBe(201);
  return res.json();
}

function auditRows(entity: string, entityId: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entity, entity), eq(auditLog.entityId, entityId)))
    .orderBy(auditLog.at);
}

describe('users API access', () => {
  it('401 without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users' });
    expect(res.statusCode).toBe(401);
  });

  it('a manager is forbidden from listing or creating users', async () => {
    await db.insert(users).values({
      name: 'Manager',
      phone: '9800000002',
      role: 'manager',
      passwordHash: await hashPassword('manager-pass-1'),
    });
    const { accessToken } = (await login('9800000002', 'manager-pass-1')).json();
    const post = await as(accessToken, 'POST', '/api/users', {
      name: 'X',
      phone: '9800000099',
      password: 'whatever-1',
      role: 'supervisor',
    });
    expect(post.statusCode).toBe(403);
    expect(post.json().code).toBe('FORBIDDEN');
    expect((await as(accessToken, 'GET', '/api/users')).statusCode).toBe(403);
    const [created] = await db.select().from(users).where(eq(users.phone, '9800000099'));
    expect(created).toBeUndefined();
  });
});

describe('owner manages users', () => {
  it('creates a user, never returns secrets, and writes an audit row', async () => {
    const user = await createUser({
      name: 'Ramesh',
      phone: '9800000010',
      password: 'super-pass-1',
      role: 'supervisor',
    });
    expect(user).toMatchObject({ name: 'Ramesh', phone: '9800000010', role: 'supervisor', active: true });
    expect(user).not.toHaveProperty('passwordHash');

    const list = (await as(ownerToken, 'GET', '/api/users')).json();
    expect(list.map((u: { phone: string }) => u.phone)).toContain('9800000010');
    expect(JSON.stringify(list)).not.toMatch(/argon2/);

    const rows = await auditRows('users', user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: ownerId, role: 'owner', action: 'create', before: null });
    expect(rows[0]!.after).toMatchObject({ phone: '9800000010', role: 'supervisor' });
    expect(JSON.stringify(rows[0]!.after)).not.toMatch(/argon2|password/i);
  });

  it('409 PHONE_TAKEN for a duplicate phone', async () => {
    const res = await as(ownerToken, 'POST', '/api/users', {
      name: 'Dup',
      phone: OWNER.phone,
      password: 'whatever-1',
      role: 'manager',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('PHONE_TAKEN');
  });

  it('400 VALIDATION for a bad role or short password', async () => {
    const res = await as(ownerToken, 'POST', '/api/users', {
      name: 'Bad',
      phone: '9800000011',
      password: 'short',
      role: 'boss',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('VALIDATION');
    expect(Object.keys(res.json().fields)).toEqual(expect.arrayContaining(['password', 'role']));
  });

  it('updates a user and audits before/after', async () => {
    const user = await createUser({ name: 'Old', phone: '9800000012', password: 'pass-pass-1', role: 'manager' });
    const res = await as(ownerToken, 'PATCH', `/api/users/${user.id}`, { name: 'New', role: 'accountant' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'New', role: 'accountant' });
    const rows = await auditRows('users', user.id);
    expect(rows.map((r) => r.action)).toEqual(['create', 'update']);
    expect(rows[1]!.before).toMatchObject({ name: 'Old', role: 'manager' });
    expect(rows[1]!.after).toMatchObject({ name: 'New', role: 'accountant' });
  });

  it('a password change through PATCH lets the user log in with the new password only', async () => {
    const user = await createUser({ name: 'Pw', phone: '9800000013', password: 'first-pass-1', role: 'manager' });
    const res = await as(ownerToken, 'PATCH', `/api/users/${user.id}`, { password: 'second-pass-1' });
    expect(res.statusCode).toBe(200);
    expect((await login('9800000013', 'first-pass-1')).statusCode).toBe(401);
    expect((await login('9800000013', 'second-pass-1')).statusCode).toBe(200);
    const rows = await auditRows('users', user.id);
    expect(rows.at(-1)!.after).toMatchObject({ passwordChanged: true });
    expect(JSON.stringify(rows.at(-1))).not.toMatch(/second-pass-1|argon2/);
  });

  it('400 VALIDATION for an empty patch', async () => {
    const res = await as(ownerToken, 'PATCH', `/api/users/${ownerId}`, {});
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'VALIDATION', message: 'Nothing to update' });
  });

  it('404 USER_NOT_FOUND for an unknown id', async () => {
    const res = await as(ownerToken, 'PATCH', '/api/users/00000000-0000-4000-8000-000000000000', { name: 'X' });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('USER_NOT_FOUND');
  });

  it('deactivating a user blocks login and revokes their sessions', async () => {
    const user = await createUser({ name: 'Gone', phone: '9800000014', password: 'gone-pass-1', role: 'manager' });
    const { refreshToken } = (await login('9800000014', 'gone-pass-1')).json();
    const res = await as(ownerToken, 'PATCH', `/api/users/${user.id}`, { active: false });
    expect(res.statusCode).toBe(200);
    expect((await login('9800000014', 'gone-pass-1')).statusCode).toBe(401);
    const r = await app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken } });
    expect(r.statusCode).toBe(401);
  });

  it('refuses to deactivate or demote the last active owner', async () => {
    for (const patch of [{ active: false }, { role: 'manager' }]) {
      const res = await as(ownerToken, 'PATCH', `/api/users/${ownerId}`, patch);
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('LAST_OWNER');
    }
  });

  it('revokes all sessions of a user', async () => {
    const user = await createUser({ name: 'Rev', phone: '9800000015', password: 'rev-pass-1', role: 'manager' });
    const a = (await login('9800000015', 'rev-pass-1')).json();
    const b = (await login('9800000015', 'rev-pass-1')).json();
    const res = await as(ownerToken, 'POST', `/api/users/${user.id}/sessions/revoke`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ revoked: 2 });
    for (const t of [a.refreshToken, b.refreshToken]) {
      const r = await app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken: t } });
      expect(r.json().code).toBe('SESSION_REVOKED');
    }
    const rows = await auditRows('users', user.id);
    expect(rows.at(-1)).toMatchObject({ action: 'sessions.revoke', after: { revoked: 2 } });
  });
});

describe('project assignment', () => {
  it('owner creates a supervisor and assigns a project; the supervisor sees only that project', async () => {
    const sup = await createUser({ name: 'Suresh', phone: '9800000020', password: 'super-pass-2', role: 'supervisor' });
    const put = await as(ownerToken, 'PUT', `/api/users/${sup.id}/projects`, { projectIds: [projectA] });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ projectIds: [projectA] });

    const audit = await auditRows('user_projects', sup.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'update', before: { projectIds: [] }, after: { projectIds: [projectA] } });

    const { accessToken } = (await login('9800000020', 'super-pass-2')).json();
    const mine = await as(accessToken, 'GET', '/api/projects');
    expect(mine.statusCode).toBe(200);
    expect(mine.json().map((p: { id: string }) => p.id)).toEqual([projectA]);
    expect((await as(accessToken, 'GET', '/api/me')).json().projectIds).toEqual([projectA]);

    const all = await as(ownerToken, 'GET', '/api/projects');
    expect(all.json().map((p: { code: string }) => p.code)).toEqual(['P-A', 'P-B']);

    // Re-assigning replaces the set.
    const swap = await as(ownerToken, 'PUT', `/api/users/${sup.id}/projects`, { projectIds: [projectB] });
    expect(swap.json()).toEqual({ projectIds: [projectB] });
    const after = await as(accessToken, 'GET', '/api/projects');
    expect(after.json().map((p: { id: string }) => p.id)).toEqual([projectB]);
  });

  it('a supervisor with no projects sees none', async () => {
    await createUser({ name: 'Idle', phone: '9800000021', password: 'idle-pass-1', role: 'supervisor' });
    const { accessToken } = (await login('9800000021', 'idle-pass-1')).json();
    expect((await as(accessToken, 'GET', '/api/projects')).json()).toEqual([]);
  });

  it('400 UNKNOWN_PROJECT for a project that does not exist', async () => {
    const sup = await createUser({ name: 'S3', phone: '9800000022', password: 'super-pass-3', role: 'supervisor' });
    const res = await as(ownerToken, 'PUT', `/api/users/${sup.id}/projects`, {
      projectIds: ['00000000-0000-4000-8000-000000000000'],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('UNKNOWN_PROJECT');
  });
});
