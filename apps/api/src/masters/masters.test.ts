import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { testApp } from '../test/helpers.js';
import { seed } from '../db/seed.js';
import { accounts } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { projects } from '../db/schema/masters.js';
import type { Db } from '../db/client.js';

const OWNER = { phone: '9800000001', password: 'owner-pass-1' };
const GSTIN_MP = '23ABCDE1234F1Z5';

let ctx: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
let db: Db;
let ownerToken: string;
let managerToken: string;
let supervisorToken: string;
let assignedProject: string;

beforeAll(async () => {
  ctx = await testApp();
  app = ctx.app;
  db = ctx.db;
  await seed(db, { ownerPhone: OWNER.phone, ownerPassword: OWNER.password });
  ownerToken = (await login(OWNER.phone, OWNER.password)).json().accessToken;
  const [p] = await db
    .insert(projects)
    .values({ code: 'P-ASSIGNED', name: 'Assigned', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' })
    .returning({ id: projects.id });
  assignedProject = p!.id;
  managerToken = await newUserToken('9800000011', 'manager');
  supervisorToken = await newUserToken('9800000012', 'supervisor');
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

async function newUserToken(phone: string, role: string): Promise<string> {
  const res = await as(ownerToken, 'POST', '/api/users', { name: role, phone, password: 'user-pass-123', role });
  expect(res.statusCode).toBe(201);
  return (await login(phone, 'user-pass-123')).json().accessToken;
}

const vendor = (over: Record<string, unknown> = {}) => ({ type: 'vendor', name: 'Shree Cement', ...over });
const partner = (over: Record<string, unknown> = {}) => ({ type: 'partner', name: 'Ramesh', profitShareBps: 5000, ...over });

describe('parties', () => {
  it('rejects an invalid GSTIN with a field error', async () => {
    const res = await as(ownerToken, 'POST', '/api/parties', vendor({ gstin: 'NOTAGSTIN' }));
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('VALIDATION');
    expect(res.json().fields.gstin).toBeDefined();
  });

  it('rejects a GSTIN whose state differs from state_code', async () => {
    const res = await as(ownerToken, 'POST', '/api/parties', vendor({ gstin: GSTIN_MP, stateCode: '27' }));
    expect(res.statusCode).toBe(400);
    expect(res.json().fields.gstin).toBeDefined();
  });

  it('derives state_code from the GSTIN and uppercases GSTIN/PAN', async () => {
    const res = await as(
      ownerToken,
      'POST',
      '/api/parties',
      vendor({ name: 'Derived', gstin: GSTIN_MP.toLowerCase(), pan: 'abcde1234f' }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ gstin: GSTIN_MP, stateCode: '23', pan: 'ABCDE1234F' });
  });

  it('rejects an invalid PAN', async () => {
    const res = await as(ownerToken, 'POST', '/api/parties', vendor({ pan: '12345' }));
    expect(res.statusCode).toBe(400);
    expect(res.json().fields.pan).toBeDefined();
  });

  it('labour needs a positive daily rate; partner needs a profit share', async () => {
    const l = await as(ownerToken, 'POST', '/api/parties', { type: 'labour', name: 'Mason', dailyRatePaise: 0 });
    expect(l.statusCode).toBe(400);
    expect(l.json().fields.dailyRatePaise).toBeDefined();
    const p = await as(ownerToken, 'POST', '/api/parties', { type: 'partner', name: 'No Share' });
    expect(p.statusCode).toBe(400);
    expect(p.json().fields.profitShareBps).toBeDefined();
  });

  it('creating a partner creates Capital and Current ledgers linked to the party', async () => {
    const res = await as(ownerToken, 'POST', '/api/parties', partner());
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    const ledgers = await db.select().from(accounts).where(eq(accounts.partyId, id)).orderBy(accounts.code);
    expect(ledgers.map((a) => [a.code, a.name, a.kind, a.isGroup])).toEqual([
      ['3101', 'Ramesh Capital', 'equity', false],
      ['3201', 'Ramesh Current', 'equity', false],
    ]);
    const second = await as(ownerToken, 'POST', '/api/parties', partner({ name: 'Suresh' }));
    const more = await db.select().from(accounts).where(eq(accounts.partyId, second.json().id)).orderBy(accounts.code);
    expect(more.map((a) => a.code)).toEqual(['3102', '3202']);
  });

  it('a failed partner creation leaves no party or ledgers behind', async () => {
    const before = (await db.select().from(accounts)).length;
    const res = await as(ownerToken, 'POST', '/api/parties', partner({ name: 'Bad', gstin: 'x' }));
    expect(res.statusCode).toBe(400);
    expect((await db.select().from(accounts)).length).toBe(before);
  });

  it('a supervisor cannot create a party', async () => {
    const res = await as(supervisorToken, 'POST', '/api/parties', vendor());
    expect(res.statusCode).toBe(403);
  });

  it('list filters by type; a supervisor may list labour only', async () => {
    await as(ownerToken, 'POST', '/api/parties', { type: 'labour', name: 'Mason A', dailyRatePaise: 80000 });
    const labour = await as(ownerToken, 'GET', '/api/parties?type=labour');
    expect(labour.statusCode).toBe(200);
    expect(labour.json().length).toBeGreaterThan(0);
    expect(labour.json().every((p: { type: string }) => p.type === 'labour')).toBe(true);
    const vendors = await as(managerToken, 'GET', '/api/parties?type=vendor');
    expect(vendors.json().every((p: { type: string }) => p.type === 'vendor')).toBe(true);

    expect((await as(supervisorToken, 'GET', '/api/parties?type=labour')).statusCode).toBe(200);
    expect((await as(supervisorToken, 'GET', '/api/parties?type=vendor')).statusCode).toBe(403);
    expect((await as(supervisorToken, 'GET', '/api/parties')).statusCode).toBe(403);
    expect((await as(ownerToken, 'GET', '/api/parties?type=bogus')).statusCode).toBe(400);
  });

  it('PATCH writes an audit row with before and after, and validates the merged party', async () => {
    const created = (await as(ownerToken, 'POST', '/api/parties', vendor({ name: 'Audited' }))).json();
    const res = await as(managerToken, 'PATCH', `/api/parties/${created.id}`, { name: 'Audited Ltd', active: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'Audited Ltd', active: false });
    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'parties'), eq(auditLog.entityId, created.id), eq(auditLog.action, 'update')));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.before).toMatchObject({ name: 'Audited', active: true });
    expect(rows[0]!.after).toMatchObject({ name: 'Audited Ltd', active: false });

    const bad = await as(ownerToken, 'PATCH', `/api/parties/${created.id}`, { gstin: GSTIN_MP, stateCode: '27' });
    expect(bad.statusCode).toBe(400);
    expect((await as(supervisorToken, 'PATCH', `/api/parties/${created.id}`, { name: 'x' })).statusCode).toBe(403);
    expect((await as(ownerToken, 'PATCH', `/api/parties/${created.id}`, { type: 'client' })).statusCode).toBe(400);
  });

  it('renaming a partner renames its ledgers', async () => {
    const p = (await as(ownerToken, 'POST', '/api/parties', partner({ name: 'Old Name' }))).json();
    await as(ownerToken, 'PATCH', `/api/parties/${p.id}`, { name: 'New Name' });
    const names = (await db.select().from(accounts).where(eq(accounts.partyId, p.id)).orderBy(accounts.code)).map((a) => a.name);
    expect(names).toEqual(['New Name Capital', 'New Name Current']);
  });

  it('404 for an unknown party', async () => {
    const res = await as(ownerToken, 'GET', '/api/parties/00000000-0000-4000-8000-000000000000');
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('PARTY_NOT_FOUND');
  });
});

describe('projects', () => {
  const body = (over: Record<string, unknown> = {}) => ({
    code: 'PRJ-1',
    name: 'Tower',
    type: 'turnkey',
    siteAddress: 'Indore',
    stateCode: '23',
    ...over,
  });

  it('creates, rejects a duplicate code with 409, and audits', async () => {
    const res = await as(managerToken, 'POST', '/api/projects', body());
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ code: 'PRJ-1', status: 'active' });
    const dup = await as(ownerToken, 'POST', '/api/projects', body({ name: 'Other' }));
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('PROJECT_CODE_TAKEN');
    const rows = await db.select().from(auditLog).where(eq(auditLog.entityId, res.json().id));
    expect(rows.map((r) => r.action)).toContain('create');
  });

  it('a supervisor cannot create or patch projects', async () => {
    expect((await as(supervisorToken, 'POST', '/api/projects', body({ code: 'X' }))).statusCode).toBe(403);
    expect((await as(supervisorToken, 'PATCH', `/api/projects/${assignedProject}`, { name: 'x' })).statusCode).toBe(403);
  });

  it('validates the client party and partial geofences', async () => {
    const ghost = await as(ownerToken, 'POST', '/api/projects', body({ code: 'G1', clientPartyId: '00000000-0000-4000-8000-000000000000' }));
    expect(ghost.statusCode).toBe(400);
    expect(ghost.json().code).toBe('UNKNOWN_CLIENT');
    const supplier = (await as(ownerToken, 'POST', '/api/parties', vendor({ name: 'NotClient' }))).json();
    const wrongType = await as(ownerToken, 'POST', '/api/projects', body({ code: 'G2', clientPartyId: supplier.id }));
    expect(wrongType.json().code).toBe('UNKNOWN_CLIENT');
    const partial = await as(ownerToken, 'POST', '/api/projects', body({ code: 'G3', geofenceLat: 23.2 }));
    expect(partial.statusCode).toBe(400);
  });

  it('Close closes a project and audits before/after; unknown id is 404', async () => {
    const created = (await as(ownerToken, 'POST', '/api/projects', body({ code: 'CLOSE-ME' }))).json();
    // Pass 10, 3.6: a plain status change is refused; Close checks what is still open.
    expect((await as(ownerToken, 'PATCH', `/api/projects/${created.id}`, { status: 'closed' })).json().code).toBe('PROJECT_CLOSE_CHECK');
    const res = await as(ownerToken, 'POST', `/api/projects/${created.id}/close`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('closed');
    const [row] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, created.id), eq(auditLog.action, 'close')));
    expect(row!.before).toMatchObject({ status: 'active' });
    expect(row!.after).toMatchObject({ status: 'closed' });
    const clash = await as(ownerToken, 'PATCH', `/api/projects/${created.id}`, { code: 'PRJ-1' });
    expect(clash.statusCode).toBe(409);
    expect((await as(ownerToken, 'PATCH', '/api/projects/00000000-0000-4000-8000-000000000000', { name: 'x' })).statusCode).toBe(404);
  });

  it('GET one project: supervisor only for an assigned project', async () => {
    expect((await as(ownerToken, 'GET', `/api/projects/${assignedProject}`)).statusCode).toBe(200);
    expect((await as(supervisorToken, 'GET', `/api/projects/${assignedProject}`)).statusCode).toBe(403);
  });
});

describe('settings', () => {
  it('owner, manager and accountant read; supervisor cannot', async () => {
    const one = await as(managerToken, 'GET', '/api/settings/company.state_code');
    expect(one.statusCode).toBe(200);
    expect(one.json()).toEqual({ key: 'company.state_code', value: '23' });
    const all = await as(ownerToken, 'GET', '/api/settings');
    expect(all.json().find((s: { key: string }) => s.key === 'gst.rates').value).toEqual([0, 100, 150, 500, 1200, 1800, 2800, 4000]);
    expect((await as(supervisorToken, 'GET', '/api/settings')).statusCode).toBe(403);
    expect((await as(supervisorToken, 'GET', '/api/settings/company.name')).statusCode).toBe(403);
  });

  it('only the owner can PUT; the change is audited', async () => {
    expect((await as(managerToken, 'PUT', '/api/settings/company.name', { value: 'X' })).statusCode).toBe(403);
    const res = await as(ownerToken, 'PUT', '/api/settings/company.name', { value: 'Aghora Buildcon LLP' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ key: 'company.name', value: 'Aghora Buildcon LLP' });
    const [row] = await db.select().from(auditLog).where(and(eq(auditLog.entity, 'settings'), eq(auditLog.entityId, 'company.name')));
    expect(row!.before).toEqual({ value: 'Aghora Buildcon' });
    expect(row!.after).toEqual({ value: 'Aghora Buildcon LLP' });
  });

  it('stores JSON null and rejects values of the wrong shape', async () => {
    const nul = await as(ownerToken, 'PUT', '/api/settings/company.gstin', { value: null });
    expect(nul.statusCode).toBe(200);
    expect((await as(ownerToken, 'GET', '/api/settings/company.gstin')).json()).toEqual({ key: 'company.gstin', value: null });
    const bad = await as(ownerToken, 'PUT', '/api/settings/gst.rates', { value: ['x'] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('VALIDATION');
  });

  it('company.address is seeded empty and the owner can set it (printed on the tax invoice)', async () => {
    expect((await as(ownerToken, 'GET', '/api/settings/company.address')).json()).toEqual({ key: 'company.address', value: '' });
    const address = 'Plot 7, Shivaji Nagar\nBhopal 462016';
    const res = await as(ownerToken, 'PUT', '/api/settings/company.address', { value: `  ${address} ` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ key: 'company.address', value: address });
    const tooLong = await as(ownerToken, 'PUT', '/api/settings/company.address', { value: 'x'.repeat(501) });
    expect(tooLong.statusCode).toBe(400);
  });

  it('unknown keys are 404 SETTING_NOT_FOUND on GET and PUT', async () => {
    const g = await as(ownerToken, 'GET', '/api/settings/nope.key');
    expect(g.statusCode).toBe(404);
    expect(g.json().code).toBe('SETTING_NOT_FOUND');
    const p = await as(ownerToken, 'PUT', '/api/settings/nope.key', { value: 1 });
    expect(p.statusCode).toBe(404);
    expect(p.json().code).toBe('SETTING_NOT_FOUND');
  });
});
