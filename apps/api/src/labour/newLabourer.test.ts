import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { parties, projects } from '../db/schema/masters.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 9, 4.1 (research L1, U3): the supervisor adds a new labourer from the attendance screen.
// He has no daily rate until the office sets one, and the wage sheet waits for it.
let w: VoucherWorld;
let otherProject: string;

const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
function day(n: number): string {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'P-2', name: 'Fictional Other Site', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  otherProject = p!.id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('new labourer from the site', () => {
  let rameshId: string;

  it('supervisor adds and marks a new labourer', async () => {
    const created = ok(await go(w.supervisor, 'POST', `/api/projects/${w.projectId}/labourers`, { name: 'Ramesh (fictional)', skill: 'skilled' }), 201);
    rameshId = created.id;
    expect(created).toMatchObject({ name: 'Ramesh (fictional)', skill: 'skilled', type: 'labour', active: true });
    expect('dailyRatePaise' in created).toBe(false);
    const [party] = await w.db.select().from(parties).where(eq(parties.id, rameshId));
    expect(party!.dailyRatePaise).toBeNull();
    const [audit] = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'parties'), eq(auditLog.entityId, rameshId)));
    expect(audit).toMatchObject({ action: 'create' });
    expect(JSON.stringify(audit!.after)).toContain('added on site');

    ok(await go(w.supervisor, 'PUT', `/api/projects/${w.projectId}/attendance/${day(1)}`, { entries: [{ partyId: rameshId, status: 'P' }] }));
    const grid = ok(await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/attendance?from=${day(1)}&to=${day(1)}`));
    expect(grid.labourers.map((l: { name: string }) => l.name)).toContain('Ramesh (fictional)');
  });

  it('wage sheet waits for the rate', async () => {
    const refused = await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: day(1), to: day(1) });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json()).toMatchObject({ code: 'LABOUR_RATE_MISSING', message: 'Set the daily rate for 1 new labourer.' });

    const labour = ok(await go(w.accountant, 'GET', '/api/labourers/rate-to-set'));
    expect(labour.map((l: { name: string }) => l.name)).toEqual(['Ramesh (fictional)']);

    const set = ok(await go(w.accountant, 'PUT', `/api/labourers/${rameshId}/rate`, { dailyRatePaise: 80_000 }));
    expect(set.dailyRatePaise).toBe(80_000);
    expect(ok(await go(w.accountant, 'GET', '/api/labourers/rate-to-set'))).toEqual([]);

    const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: day(1), to: day(1) }), 201);
    expect(sheet.lines[0]).toMatchObject({ partyId: rameshId, dailyRatePaise: 80_000 });
    const submitted = ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/submit`, {}));
    expect(submitted.status).toBe('submitted');
  });

  it('supervisor cannot set the rate', async () => {
    const res = await go(w.supervisor, 'PUT', `/api/labourers/${rameshId}/rate`, { dailyRatePaise: 90_000 });
    expect(res.statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', '/api/labourers/rate-to-set')).statusCode).toBe(403);
  });

  it('no project access, no labourer', async () => {
    const res = await go(w.supervisor, 'POST', `/api/projects/${otherProject}/labourers`, { name: 'Suresh (fictional)', skill: 'unskilled' });
    expect(res.statusCode).toBe(403);
    const accountant = await go(w.accountant, 'POST', `/api/projects/${w.projectId}/labourers`, { name: 'Suresh (fictional)', skill: 'unskilled' });
    expect(accountant.statusCode).toBe(403);
    const none = await w.db.select().from(parties).where(eq(parties.name, 'Suresh (fictional)'));
    expect(none).toEqual([]);
  });

  it('the rate must be above zero and the party a labourer', async () => {
    expect((await go(w.accountant, 'PUT', `/api/labourers/${rameshId}/rate`, { dailyRatePaise: 0 })).statusCode).toBe(400);
    const vendor = await go(w.accountant, 'PUT', `/api/labourers/${w.vendorId}/rate`, { dailyRatePaise: 80_000 });
    expect(vendor.statusCode).toBe(422);
  });
});

// Pass 9 review I-4: a new labourer sent twice is added once, and a second person with the same
// name on the labour list is a question, not a silent duplicate.
describe('new labourer, retried', () => {
  it('the same request id returns the first labourer', async () => {
    const requestId = (await import('node:crypto')).randomUUID();
    const body = { name: 'Suresh (fictional)', skill: 'unskilled', requestId, expectedOperatorId: w.supervisor.id };
    const first = ok(await go(w.supervisor, 'POST', `/api/projects/${w.projectId}/labourers`, body), 201);
    const again = ok(await go(w.supervisor, 'POST', `/api/projects/${w.projectId}/labourers`, body), 200);
    expect(again.id).toBe(first.id);
    const rows = await w.db.select().from(parties).where(and(eq(parties.type, 'labour'), eq(parties.name, 'Suresh (fictional)')));
    expect(rows).toHaveLength(1);
    const changed = await go(w.supervisor, 'POST', `/api/projects/${w.projectId}/labourers`, { ...body, skill: 'skilled' });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().code).toBe('LABOURER_REQUEST_CHANGED');
  });

  it('a labourer with the same name asks first, then adds when confirmed', async () => {
    const res = await go(w.supervisor, 'POST', `/api/projects/${w.projectId}/labourers`, { name: '  suresh   (FICTIONAL) ', skill: 'unskilled' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'LABOURER_POSSIBLE_DUPLICATE' });
    expect(res.json().message).toContain('Suresh (fictional)');
    ok(await go(w.supervisor, 'POST', `/api/projects/${w.projectId}/labourers`, { name: 'Suresh (fictional)', skill: 'unskilled', confirmDuplicate: true }), 201);
  });
});
