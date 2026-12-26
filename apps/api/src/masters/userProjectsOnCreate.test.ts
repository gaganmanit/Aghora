import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { projectIdsOf } from '../auth/guard.js';
import { projects } from '../db/schema/masters.js';
import { voucherWorld, call, type VoucherWorld } from '../test/fixtures.js';

/** Pass 11, 4.2 (research R2, U5, U10): a new supervisor gets his site, and the office sees who has signed in. */
let w: VoucherWorld;

beforeAll(async () => {
  w = await voucherWorld();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

const create = (payload: Record<string, unknown>) =>
  call(w.app, w.owner, 'POST', '/api/users', { name: 'Ravi (fictional)', password: 'user-pass-123', role: 'supervisor', ...payload });

describe('a new user with projects', () => {
  it('a supervisor created with one project lands on it', async () => {
    const res = await create({ phone: '9800000050', projectIds: [w.projectId] });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().projectIds).toEqual([w.projectId]);
    expect(await projectIdsOf(w.db, res.json().id)).toEqual([w.projectId]);
    const login = await w.app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone: '9800000050', password: 'user-pass-123', device: 'vitest' } });
    const me = await w.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${login.json().accessToken}` } });
    expect(me.json().projectIds).toEqual([w.projectId]);
  });

  it('an unknown or closed project is refused, and nothing is created', async () => {
    const unknown = await create({ phone: '9800000051', projectIds: ['00000000-0000-4000-8000-000000000000'] });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().code).toBe('UNKNOWN_REFERENCE');
    const [closed] = await w.db
      .insert(projects)
      .values({ code: 'P-C', name: 'Closed site (fictional)', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23', status: 'closed' })
      .returning({ id: projects.id });
    const res = await create({ phone: '9800000051', projectIds: [closed!.id] });
    expect(res.statusCode).toBe(422);
    const list = await call(w.app, w.owner, 'GET', '/api/users');
    expect(list.json().some((u: { phone: string }) => u.phone === '9800000051')).toBe(false);
  });

  it('last sign-in shows after a login and not before', async () => {
    const res = await create({ phone: '9800000052' });
    const id = res.json().id;
    const before = (await call(w.app, w.owner, 'GET', '/api/users')).json().find((u: { id: string }) => u.id === id);
    expect(before.lastSignInAt).toBeNull();
    await w.app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone: '9800000052', password: 'user-pass-123', device: 'vitest' } });
    const after = (await call(w.app, w.owner, 'GET', '/api/users')).json().find((u: { id: string }) => u.id === id);
    expect(typeof after.lastSignInAt).toBe('string');
    expect(Date.now() - Date.parse(after.lastSignInAt)).toBeLessThan(60_000);
  });
});
