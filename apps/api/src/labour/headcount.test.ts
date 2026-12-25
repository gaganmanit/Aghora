import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { auditLog } from '../db/schema/documents.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { dailyReports, dprManpower } from '../db/schema/site.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { headcountOn } from './headcount.js';

/** Pass 11, 3.6 (research L2): a headcount that may need a registration. Names are fictional. */
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'headcount_reached'), eq(escalationTickets.status, 'open')));
const at = (date: string) => new Date(`${date}T06:00:00Z`);
let people: string[] = [];

async function present(projectId: string, date: string, n: number) {
  for (const partyId of people.slice(0, n)) await w.db.insert(attendance).values({ projectId, partyId, date, status: n % 2 ? 'P' : 'H', markedBy: w.supervisor.id });
}

beforeAll(async () => {
  w = await billWorld();
  for (let i = 1; i <= 12; i += 1) {
    const [p] = await w.db.insert(parties).values({ type: 'labour', name: `Worker ${i} (fictional)`, dailyRatePaise: 50_000 }).returning({ id: parties.id });
    people.push(p!.id);
  }
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('a headcount that may need a registration', () => {
  it('the rule is in place: manager, then owner, at 0, 72 and 168 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'headcount_reached'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 72, level3Hours: 168, level1Role: 'manager', level2Role: 'owner', level3Role: 'owner', active: true });
  });

  it('nine present raises nothing', async () => {
    await present(w.projectId, '2026-12-07', 9);
    // An absent one is not counted.
    await w.db.insert(attendance).values({ projectId: w.projectId, partyId: people[9]!, date: '2026-12-07', status: 'A', markedBy: w.supervisor.id });
    expect(await headcountOn(w.db, w.projectId, '2026-12-07')).toBe(9);
    await evaluateEscalations(w.db, at('2026-12-08'));
    expect(await open()).toHaveLength(0);
  });

  it('ten raises one ticket only', async () => {
    await present(w.projectId, '2026-12-09', 10);
    await present(w.projectId, '2026-12-10', 11);
    await evaluateEscalations(w.db, at('2026-12-11'));
    await evaluateEscalations(w.db, at('2026-12-11'));
    const tickets = await open();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ entityType: 'project', entityId: w.projectId, projectId: w.projectId });
    expect(tickets[0]!.title).toBe('P-1: 10 workers on 9 Dec 2026. Ask your labour consultant about registration.');
    expect(tickets[0]!.since.toISOString()).toBe('2026-12-08T18:30:00.000Z');
  });

  it('no money in the title', async () => {
    const [t] = await open();
    expect(t!.title).not.toContain('₹');
    expect(t!.title).not.toMatch(/Rs\.?\s?\d|paise/i);
  });

  it('contractor workers on the daily report count', async () => {
    await present(w.otherProjectId, '2026-12-14', 6);
    const [d] = await w.db.insert(dailyReports).values({ projectId: w.otherProjectId, reportDate: '2026-12-14', weather: 'clear', status: 'draft', createdBy: w.supervisor.id }).returning();
    await w.db.insert(dprManpower).values({ dprId: d!.id, lineNo: 1, source: 'contractor', contractorId: w.contractorId, trade: 'Masons', headcount: 4 });
    // Direct workers on the report are already in attendance, so they are not counted twice.
    await w.db.insert(dprManpower).values({ dprId: d!.id, lineNo: 2, source: 'direct', trade: 'Helpers', headcount: 6 });
    const status = (s: 'draft' | 'submitted' | 'cancelled') => w.db.update(dailyReports).set({ status: s, docNo: s === 'draft' ? null : 'DPR/TEST/10' }).where(eq(dailyReports.id, d!.id));
    // A draft or cancelled report does not count.
    expect(await headcountOn(w.db, w.otherProjectId, '2026-12-14')).toBe(6);
    await status('cancelled');
    expect(await headcountOn(w.db, w.otherProjectId, '2026-12-14')).toBe(6);
    await status('submitted');
    expect(await headcountOn(w.db, w.otherProjectId, '2026-12-14')).toBe(10);
    await evaluateEscalations(w.db, at('2026-12-15'));
    const other = (await open()).filter((t) => t.entityId === w.otherProjectId);
    expect(other.map((t) => t.title)).toEqual(['P-2: 10 workers on 14 Dec 2026. Ask your labour consultant about registration.']);
  });

  it('the answer closes it', async () => {
    const body = { answer: 'Consultant says register within 60 days; applied on 18 Dec.', answeredOn: '2026-12-18' };
    expect((await call(w.app, w.accountant, 'POST', `/api/projects/${w.projectId}/headcount-answer`, body)).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', `/api/projects/${w.projectId}/headcount-answer`, body)).statusCode).toBe(403);
    const short = await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/headcount-answer`, { ...body, answer: 'ok' });
    expect(short.statusCode).toBe(400);
    const saved = ok(await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/headcount-answer`, body), 201);
    expect(saved).toMatchObject({ projectId: w.projectId, reachedOn: '2026-12-09', answeredOn: '2026-12-18', answeredBy: w.manager.id });
    expect((await open()).filter((t) => t.entityId === w.projectId)).toHaveLength(0);
    // Answered once: a second is refused, and later evaluations raise nothing again.
    const again = await call(w.app, w.owner, 'POST', `/api/projects/${w.projectId}/headcount-answer`, body);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('HEADCOUNT_ANSWERED');
    await evaluateEscalations(w.db, at('2026-12-21'));
    expect((await open()).filter((t) => t.entityId === w.projectId)).toHaveLength(0);
    const audit = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'headcount_answers'), eq(auditLog.entityId, w.projectId)));
    expect(audit).toHaveLength(1);
    // The project's headcount page shows it.
    const view = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${w.projectId}/headcount`));
    expect(view).toMatchObject({ watch: 10, reachedOn: '2026-12-09', reachedCount: 10, answer: { answer: body.answer, answeredOn: '2026-12-18' } });
  });

  it('a site that has not reached it cannot be answered', async () => {
    const res = await call(w.app, w.owner, 'POST', `/api/projects/${w.otherProjectId}/headcount-answer`, { answer: 'Not needed yet, says the consultant.', answeredOn: '2026-12-13' });
    // P-2 reached it on 14 Dec: an answer dated before that is refused.
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('HEADCOUNT_ANSWER_BEFORE');
  });

  it('review M-8: a malformed site id is a 400, not a 500', async () => {
    for (const [method, url] of [['GET', '/api/projects/abc/headcount'], ['POST', '/api/projects/abc/headcount-answer']] as const) {
      const res = await call(w.app, w.owner, method, url, method === 'POST' ? { answer: 'Not needed yet, says the consultant.', answeredOn: '2026-12-18' } : undefined);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().code).toBe('VALIDATION');
    }
  });

  it("review M-8: a day's count reads only that site and day", async () => {
    expect(await headcountOn(w.db, w.projectId, '2026-12-09')).toBe(10);
    expect(await headcountOn(w.db, w.projectId, '2026-12-01')).toBe(0);
  });
});
