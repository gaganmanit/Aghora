import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { projects } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 10, 4.5 (research QA3): the end of the defect repair period: inspect with the client.
let w: BillWorld;
let villaId: string;
let devProjectId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'dlp_ending'), eq(escalationTickets.status, 'open')));
const ist = (date: string) => new Date(`${date}T09:00:00+05:30`);
async function issued(projectId: string, unit: string, handoverDate: string, dlpMonths: number, by: Signed = w.manager) {
  const h = ok(await call(w.app, by, 'POST', '/api/handovers', { projectId, unit, handoverDate, receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths, checklist: [] }), 201);
  ok(await call(w.app, by, 'POST', `/api/handovers/${h.id}/submit`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/handovers/${h.id}/approve`, {}));
  return h.id as string;
}

beforeAll(async () => {
  w = await billWorld();
  villaId = await issued(w.projectId, 'Villa 3', '2027-04-01', 12);
  const [p] = await w.db.insert(projects).values({ code: 'DEV-2', name: 'Fictional Towers', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  devProjectId = p!.id;
  await issued(devProjectId, 'Flat 101', '2027-04-01', 60);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the end of the defect repair period', () => {
  it('the rule is in place: manager, then owner, at 0, 168 and 336 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'dlp_ending'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 168, level3Hours: 336, level1Role: 'manager', level2Role: 'owner', level3Role: 'owner', active: true });
  });

  it('opens on 1 March for a 31 March end, once', async () => {
    const villa = ok(await call(w.app, w.manager, 'GET', `/api/handovers/${villaId}`));
    expect(villa.dlpEndsOn).toBe('2028-03-31');
    await evaluateEscalations(w.db, ist('2028-02-29'));
    expect(await open()).toHaveLength(0);
    await evaluateEscalations(w.db, ist('2028-03-01'));
    const t = await open();
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ entityType: 'handover', entityId: villaId, projectId: w.projectId, link: `/handover/${villaId}` });
    expect(t[0]!.title).toBe('Defect repair period ends 31 Mar 2028: P-1 Villa 3. Inspect with the client. 0 tickets open, 0 warranties.');
    expect(t[0]!.since.toISOString()).toBe(new Date('2028-03-01T00:00:00+05:30').toISOString());
    await evaluateEscalations(w.db, ist('2028-03-02'));
    expect(await open()).toHaveLength(1);
  });

  it('development unit waits for its own date', async () => {
    const t = await open();
    expect(t.every((x) => x.projectId !== devProjectId)).toBe(true);
  });

  it('end inspection resolves it', async () => {
    const bad = await call(w.app, w.manager, 'POST', `/api/handovers/${villaId}/end-inspection`, { inspectedOn: '2026-12-24', note: '' });
    expect(bad.statusCode).toBe(400);
    const done = ok(await call(w.app, w.manager, 'POST', `/api/handovers/${villaId}/end-inspection`, { inspectedOn: '2026-12-24', note: 'Walked through with Mrs A. Sharma (fictional); nothing open' }));
    expect(done).toMatchObject({ dlpEndInspectedOn: '2026-12-24', dlpEndNote: 'Walked through with Mrs A. Sharma (fictional); nothing open' });
    expect((await call(w.app, w.supervisor, 'POST', `/api/handovers/${villaId}/end-inspection`, { inspectedOn: '2026-12-24', note: 'Fictional' })).statusCode).toBe(403);
    await evaluateEscalations(w.db, ist('2028-03-03'));
    expect(await open()).toHaveLength(0);
  });

  it('retention shows to the office only', async () => {
    const office = ok(await call(w.app, w.manager, 'GET', `/api/handovers/${villaId}`));
    expect(office.retentionHeld).toEqual([]);
    const site = ok(await call(w.app, w.supervisor, 'GET', `/api/handovers/${villaId}`));
    expect(site).not.toHaveProperty('retentionHeld');
    expect(JSON.stringify(site)).not.toMatch(/Paise/);
  });
});
