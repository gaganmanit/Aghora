import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { eq } from 'drizzle-orm';
import { projects } from '../db/schema/masters.js';
import { handovers } from '../db/schema/quality.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { dlpTicketDue } from './defects.js';

// Pass 10, 4.2 (research J2): a development unit gets five years of defect repair (RERA Act
// section 14(3); CA or lawyer to confirm), and its defect tickets a 30-day target.
let w: BillWorld;
let devProjectId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const handover = (projectId: string, unit: string, dlpMonths: number, handoverDate = todayIst()) =>
  call(w.app, w.manager, 'POST', '/api/handovers', { projectId, unit, handoverDate, receivedBy: 'Mr B. Verma (fictional)', dlpMonths, checklist: [] });
async function issued(projectId: string, unit: string, dlpMonths: number) {
  const h = ok(await handover(projectId, unit, dlpMonths), 201);
  ok(await call(w.app, w.manager, 'POST', `/api/handovers/${h.id}/submit`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/handovers/${h.id}/approve`, {}));
  return h.id as string;
}
const ticket = (projectId: string, handoverId: string) =>
  call(w.app, w.manager, 'POST', '/api/dlp-tickets', { projectId, handoverId, reportedOn: todayIst(), reportedBy: 'Mr B. Verma (fictional)', description: 'Bathroom tap leaks (fictional)', category: 'plumbing', severity: 'minor' });
const plus = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  w = await billWorld();
  const [p] = await w.db.insert(projects).values({ code: 'DEV-1', name: 'Fictional Heights', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  devProjectId = p!.id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('five years for a development unit', () => {
  it('development opens with sixty', async () => {
    const d = ok(await call(w.app, w.manager, 'GET', `/api/handovers/dlp-default?projectId=${devProjectId}&unit=Flat%20302`));
    expect(d).toEqual({ months: 60, source: 'development', agreementNo: null, minimum: 60 });
  });

  it('twelve is refused', async () => {
    const res = await handover(devProjectId, 'Flat 302', 12);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('DLP_DEVELOPMENT_MIN');
    const h = ok(await handover(devProjectId, 'Flat 303', 60), 201);
    expect(h).toMatchObject({ dlpSource: 'development', dlpMonths: 60 });
    const patch = await call(w.app, w.manager, 'PATCH', `/api/handovers/${h.id}`, { dlpMonths: 24 });
    expect(patch.json().code).toBe('DLP_DEVELOPMENT_MIN');
  });

  it('ticket target is thirty days', async () => {
    expect(dlpTicketDue({ development: true, reportedOn: '2027-05-01', slaDays: 7, developmentDays: 30 })).toBe('2027-05-31');
    expect(dlpTicketDue({ development: true, reportedOn: '2027-05-01', typed: '2027-05-10', slaDays: 7, developmentDays: 30 })).toBe('2027-05-10');
    const id = await issued(devProjectId, 'Flat 401', 60);
    const t = ok(await ticket(devProjectId, id), 201);
    expect(t.dueDate).toBe(plus(todayIst(), 30));
  });

  it('turnkey is unchanged', async () => {
    const d = ok(await call(w.app, w.manager, 'GET', `/api/handovers/dlp-default?projectId=${w.projectId}&unit=Main%20house`));
    expect(d).toEqual({ months: 12, source: 'setting', agreementNo: null, minimum: null });
    const id = await issued(w.projectId, 'Main house', 6);
    const t = ok(await ticket(w.projectId, id), 201);
    expect(t.dueDate).toBe(plus(todayIst(), 7));
    expect(dlpTicketDue({ development: false, reportedOn: '2027-05-01', slaDays: 7, developmentDays: 30 })).toBe('2027-05-08');
  });

  it('review M-10: a draft made before Pass 10 with twelve months can be edited, and is held at the floor when sent for issue', async () => {
    const h = ok(await handover(devProjectId, 'Flat 501', 60), 201);
    await w.db.update(handovers).set({ dlpMonths: 12 }).where(eq(handovers.id, h.id));
    ok(await call(w.app, w.manager, 'PATCH', `/api/handovers/${h.id}`, { receivedBy: 'Mrs A. Sharma (fictional)' }));
    const sent = await call(w.app, w.manager, 'POST', `/api/handovers/${h.id}/submit`, {});
    expect(sent.statusCode, sent.body).toBe(422);
    expect(sent.json().code).toBe('DLP_DEVELOPMENT_MIN');
    expect((await call(w.app, w.manager, 'PATCH', `/api/handovers/${h.id}`, { dlpMonths: 24 })).json().code).toBe('DLP_DEVELOPMENT_MIN');
    ok(await call(w.app, w.manager, 'PATCH', `/api/handovers/${h.id}`, { dlpMonths: 60 }));
    ok(await call(w.app, w.manager, 'POST', `/api/handovers/${h.id}/submit`, {}));
  });
});
