import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { escalationTickets } from '../db/schema/alerts.js';
import { projects } from '../db/schema/masters.js';
import { evaluateEscalations } from '../alerts/escalations.js';
import { and, eq } from 'drizzle-orm';
import { call, voucherWorld, type VoucherWorld, type Signed } from '../test/fixtures.js';

// Pass 8, 4.3 (research QA1): the concrete cube register and its two escalation sources.
let w: VoucherWorld;
let otherProjectId: string;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = (source: string, entityId: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, source), eq(escalationTickets.entityId, entityId), eq(escalationTickets.status, 'open')));

beforeAll(async () => {
  w = await voucherWorld();
  const [other] = await w.db.insert(projects).values({ code: 'P-9', name: 'Fictional other site', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  otherProjectId = other!.id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('concrete cube register', () => {
  it('28-day due and overdue', async () => {
    const s = ok(await go(w.supervisor, 'POST', '/api/cube-samples', { projectId: w.projectId, castOn: '2026-12-01', element: 'First floor slab', grade: 'M20', volumeCum: '12', samples: 2 }), 201);
    expect(s).toMatchObject({ due7: '2026-12-08', due28: '2026-12-29', status: 'awaiting_7', samplesExpected: 2 });
    // On 30 Dec nothing is due yet (two days' grace after day 28); on 31 Dec a ticket opens.
    await evaluateEscalations(w.db, new Date('2026-12-30T06:00:00Z'));
    expect(await open('cube_test_due', s.id)).toHaveLength(0);
    await evaluateEscalations(w.db, new Date('2026-12-31T06:00:00Z'));
    const [t] = await open('cube_test_due', s.id);
    expect(t).toMatchObject({ projectId: w.projectId });
    expect(t!.title).toContain('First floor slab');
    expect(t!.title.includes('₹')).toBe(false);
    // The 28-day result resolves it.
    ok(await go(w.supervisor, 'PATCH', `/api/cube-samples/${s.id}`, { result7Mpa: '14.0', result28Mpa: '24.5', tested28On: '2026-12-29' }));
    await evaluateEscalations(w.db, new Date('2026-12-31T07:00:00Z'));
    expect(await open('cube_test_due', s.id)).toHaveLength(0);
  });

  it('below grade', async () => {
    const s = ok(await go(w.supervisor, 'POST', '/api/cube-samples', { projectId: w.projectId, castOn: '2026-11-20', element: 'Column C4', grade: 'M20', volumeCum: '3.5', samples: 1 }), 201);
    const after = ok(await go(w.supervisor, 'PATCH', `/api/cube-samples/${s.id}`, { result28Mpa: '18.5', tested28On: '2026-12-18' }));
    expect(after.status).toBe('below_grade');
    await evaluateEscalations(w.db, new Date('2026-12-19T06:00:00Z'));
    expect(await open('cube_below_grade', s.id)).toHaveLength(1);
    // The supervisor records results; the engineer's action is an owner's or manager's.
    expect((await go(w.supervisor, 'PATCH', `/api/cube-samples/${s.id}`, { actionNote: 'Fictional core test ordered' })).statusCode).toBe(403);
    const acted = ok(await go(w.manager, 'PATCH', `/api/cube-samples/${s.id}`, { actionNote: 'Fictional core test ordered' }));
    expect(acted.actionNote).toBe('Fictional core test ordered');
    await evaluateEscalations(w.db, new Date('2026-12-19T07:00:00Z'));
    expect(await open('cube_below_grade', s.id)).toHaveLength(0);
  });

  it('lists the samples of a project with the expected count', async () => {
    const list = ok(await go(w.supervisor, 'GET', `/api/cube-samples?projectId=${w.projectId}`));
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list.find((r: { element: string }) => r.element === 'Column C4')).toMatchObject({ status: 'below_grade', samplesExpected: 1, fckMpa: 20 });
  });

  it('refuses a bad grade or volume', async () => {
    expect((await go(w.manager, 'POST', '/api/cube-samples', { projectId: w.projectId, castOn: '2026-12-01', element: 'Slab', grade: 'M40', volumeCum: '2', samples: 1 })).statusCode).toBe(400);
    expect((await go(w.manager, 'POST', '/api/cube-samples', { projectId: w.projectId, castOn: '2026-12-01', element: 'Slab', grade: 'M20', volumeCum: '0', samples: 1 })).statusCode).toBe(400);
  });

  it('supervisor of another site 404', async () => {
    const s = ok(await go(w.manager, 'POST', '/api/cube-samples', { projectId: otherProjectId, castOn: '2026-12-01', element: 'Footing F1', grade: 'M25', volumeCum: '6', samples: 2 }), 201);
    expect((await go(w.supervisor, 'PATCH', `/api/cube-samples/${s.id}`, { result7Mpa: '17.0' })).statusCode).toBe(404);
    expect((await go(w.supervisor, 'POST', '/api/cube-samples', { projectId: otherProjectId, castOn: '2026-12-01', element: 'Footing F2', grade: 'M25', volumeCum: '6', samples: 2 })).statusCode).toBe(404);
    expect((await go(w.supervisor, 'GET', `/api/cube-samples?projectId=${otherProjectId}`)).statusCode).toBe(404);
  });
});
