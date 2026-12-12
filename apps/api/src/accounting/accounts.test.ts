import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { testApp, withTx } from '../test/helpers.js';
import { CHART_OF_ACCOUNTS, seed } from '../db/seed.js';
import type { Db } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { systemAccount } from './accounts.js';
import { postEntry } from './posting.js';

const OWNER = { phone: '9800000001', password: 'owner-pass-1' };

let ctx: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
let db: Db;
let ownerToken: string;
let supervisorToken: string;
let bankGroup: string;

beforeAll(async () => {
  ctx = await testApp();
  app = ctx.app;
  db = ctx.db;
  await seed(db, { ownerPhone: OWNER.phone, ownerPassword: OWNER.password });
  ownerToken = (await login(OWNER.phone, OWNER.password)).json().accessToken;
  const res = await app.inject({
    method: 'POST',
    url: '/api/users',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: 'Sup', phone: '9800000031', password: 'user-pass-123', role: 'supervisor' },
  });
  expect(res.statusCode).toBe(201);
  supervisorToken = (await login('9800000031', 'user-pass-123')).json().accessToken;
  bankGroup = (await systemAccount(db, '1120')).id;
});

afterAll(async () => {
  await ctx.close();
});

function login(phone: string, password: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, password, device: 'vitest' } });
}

function as(token: string, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
}

const sbi = () => ({ code: '1121', name: 'SBI Current A/c', parentId: bankGroup, isCashBank: true });

describe('GET /api/accounts', () => {
  it('returns the chart as a flat list ordered by code, with parent ids', async () => {
    const res = await as(ownerToken, 'GET', '/api/accounts');
    expect(res.statusCode).toBe(200);
    const list = res.json() as Array<{ id: string; code: string; parentId: string | null; isGroup: boolean }>;
    expect(list.map((a) => a.code)).toEqual(CHART_OF_ACCOUNTS.map((a) => a.code).sort());
    const byCode = new Map(list.map((a) => [a.code, a]));
    expect(byCode.get('1120')).toMatchObject({ isGroup: true, parentId: byCode.get('1100')!.id });
    expect(byCode.get('1000')!.parentId).toBeNull();
  });

  it('needs a signed-in user', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/accounts' })).statusCode).toBe(401);
  });
});

describe('POST /api/accounts', () => {
  it('creates a bank ledger under 1120, inheriting the kind, with an audit row', async () => {
    const res = await as(ownerToken, 'POST', '/api/accounts', sbi());
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      code: '1121',
      name: 'SBI Current A/c',
      kind: 'asset',
      parentId: bankGroup,
      isGroup: false,
      isCashBank: true,
      requiresProject: false,
      controlPartyType: null,
      active: true,
    });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.entityId, res.json().id));
    expect(audit).toMatchObject({ action: 'create', entity: 'accounts' });
  });

  it('the new ledger can be posted to', async () => {
    const [owner] = await db.select().from(users);
    const [bank] = await db.select().from(accounts).where(eq(accounts.code, '1121'));
    const cash = await systemAccount(db, '1110');
    const r = await withTx(db, (tx) =>
      postEntry(
        tx,
        {
          date: '2026-12-11',
          narration: 'Cash deposited',
          sourceType: 'test',
          sourceId: randomUUID(),
          prefix: 'CV',
          lines: [
            { accountId: bank!.id, debitPaise: 10_000 },
            { accountId: cash.id, creditPaise: 10_000 },
          ],
        },
        { id: owner!.id, role: 'owner' },
      ),
    );
    expect(r.entryNo).toBe('CV/26-27/00001');
  });

  it('a taken code is 409 ACCOUNT_CODE_TAKEN', async () => {
    const res = await as(ownerToken, 'POST', '/api/accounts', { ...sbi(), name: 'Other' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ACCOUNT_CODE_TAKEN');
  });

  it('the parent must exist and be a group', async () => {
    const unknown = await as(ownerToken, 'POST', '/api/accounts', { ...sbi(), code: '1122', parentId: randomUUID() });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().code).toBe('UNKNOWN_REFERENCE');
    const cash = await systemAccount(db, '1110');
    const notGroup = await as(ownerToken, 'POST', '/api/accounts', { ...sbi(), code: '1122', parentId: cash.id });
    expect(notGroup.statusCode).toBe(422);
    expect(notGroup.json().code).toBe('PARENT_NOT_GROUP');
  });

  it('a project-cost code (5100-5699) always requires a project', async () => {
    const expenses = await systemAccount(db, '5000');
    const res = await as(ownerToken, 'POST', '/api/accounts', {
      code: '5650',
      name: 'Scaffolding Hire',
      parentId: expenses.id,
      requiresProject: false,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: 'expense', requiresProject: true });
  });

  it('accepts a control party type list; rejects bad input with 400', async () => {
    const liabilities = await systemAccount(db, '2100');
    const ok = await as(ownerToken, 'POST', '/api/accounts', {
      code: '2180',
      name: 'Security Deposits from Contractors',
      parentId: liabilities.id,
      controlPartyType: 'contractor',
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().controlPartyType).toBe('contractor');

    for (const bad of [
      { ...sbi(), code: '11' },
      { ...sbi(), code: '1123', controlPartyType: 'vendor' }, // cash/bank + control
      { ...sbi(), code: '1123', controlPartyType: 'supplier' },
      { ...sbi(), code: '1123', isGroup: true }, // unknown key: groups cannot be created
    ]) {
      const res = await as(ownerToken, 'POST', '/api/accounts', bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().code).toBe('VALIDATION');
    }
    expect(await db.select().from(accounts).where(eq(accounts.code, '1123'))).toHaveLength(0);
  });

  it('supervisors cannot create accounts', async () => {
    const res = await as(supervisorToken, 'POST', '/api/accounts', { ...sbi(), code: '1124' });
    expect(res.statusCode).toBe(403);
  });
});
