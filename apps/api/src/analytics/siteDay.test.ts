import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { dailyReports, dprHindrances, dprManpower } from '../db/schema/site.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/** Design 7, Site day: one read for each active site's day (report, people, blockers). */
let w: BillWorld;
let unassigned: Signed;
let todayReport: string;
let yesterdayReport: string;

function day(n: number): string {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
const TODAY = day(0);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await billWorld();
  unassigned = await w.newUser('9800000051', 'supervisor');
  const labourer = async (name: string) =>
    (await w.db.insert(parties).values({ type: 'labour', name, trade: 'Helper', dailyRatePaise: 50_000 }).returning({ id: parties.id }))[0]!.id;
  const [a, b, c] = [await labourer('Ramesh'), await labourer('Suresh'), await labourer('Mahesh')];
  const shuttering = (await w.db.insert(parties).values({ type: 'contractor', name: 'Patel Shuttering' }).returning({ id: parties.id }))[0]!.id;
  const mark = { projectId: w.projectId, date: TODAY, markedBy: w.supervisor.id };
  await w.db.insert(attendance).values([
    { ...mark, partyId: a, status: 'P' },
    { ...mark, partyId: b, status: 'H', outsideGeofence: true },
    { ...mark, partyId: c, status: 'A' },
  ]);
  const report = async (projectId: string, reportDate: string, status: 'draft' | 'submitted' | 'posted' | 'cancelled', docNo: string | null) =>
    (await w.db.insert(dailyReports).values({ projectId, reportDate, status, docNo, weather: 'clear', createdBy: w.supervisor.id }).returning({ id: dailyReports.id }))[0]!.id;

  // P-1: today submitted; yesterday a cancelled report replaced by a reviewed one; 3 days ago reviewed.
  todayReport = await report(w.projectId, TODAY, 'submitted', 'DPR/26-27/00009');
  await w.db.insert(dprManpower).values([
    // The direct line copies attendance; it must not be counted twice.
    { dprId: todayReport, lineNo: 1, source: 'direct', trade: 'Helper', headcount: 2 },
    { dprId: todayReport, lineNo: 2, source: 'contractor', contractorId: w.contractorId, trade: 'Plaster mason', headcount: 6 },
    { dprId: todayReport, lineNo: 3, source: 'contractor', contractorId: w.contractorId, trade: 'Helper', headcount: 2 },
    { dprId: todayReport, lineNo: 4, source: 'contractor', contractorId: shuttering, trade: 'Shuttering', headcount: 4 },
  ]);
  await w.db.insert(dprHindrances).values({ dprId: todayReport, lineNo: 1, category: 'material', description: 'Cement not received', hoursLost: '3' });
  const cancelled = await report(w.projectId, day(1), 'cancelled', 'DPR/26-27/00007');
  await w.db.insert(dprManpower).values({ dprId: cancelled, lineNo: 1, source: 'contractor', contractorId: w.contractorId, trade: 'Mason', headcount: 40 });
  yesterdayReport = await report(w.projectId, day(1), 'posted', 'DPR/26-27/00008');
  await w.db.insert(dprManpower).values({ dprId: yesterdayReport, lineNo: 1, source: 'contractor', contractorId: w.contractorId, trade: 'Mason', headcount: 5 });
  await report(w.projectId, day(3), 'posted', 'DPR/26-27/00005');
  await report(w.projectId, day(9), 'posted', 'DPR/26-27/00001');

  // P-2: only a draft today, with contractor people that do not count yet; no attendance.
  const draft = await report(w.otherProjectId, TODAY, 'draft', null);
  await w.db.insert(dprManpower).values({ dprId: draft, lineNo: 1, source: 'contractor', contractorId: w.contractorId, trade: 'Mason', headcount: 5 });
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

const site = (body: any, code: string) => body.sites.find((s: any) => s.code === code);

describe('GET /api/dashboard/site-day', () => {
  it('two sites with one not reported: counters and rows agree', async () => {
    const body = ok(await call(w.app, w.owner, 'GET', '/api/dashboard/site-day'));
    expect(body).toMatchObject({ date: TODAY, isToday: true, activeProjects: 2, reported: 1, peopleRecorded: 14, openBlockers: 1, hoursLostOpen: 3, awaitingReview: 1 });
    // Not reported first.
    expect(body.sites.map((s: any) => s.code)).toEqual(['P-2', 'P-1']);
  });

  it('counts direct labour from attendance and contractor labour from the report, once each', async () => {
    const body = ok(await call(w.app, w.manager, 'GET', `/api/dashboard/site-day?date=${TODAY}`));
    const p1 = site(body, 'P-1');
    expect(p1.report).toEqual({ id: todayReport, status: 'submitted', docNo: 'DPR/26-27/00009' });
    expect(p1.direct).toEqual({ present: 1, halfDay: 1, absent: 1, outsideGeofence: 1 });
    expect(p1.contractors).toEqual({
      headcount: 12,
      firms: 2,
      lines: [
        { contractorId: expect.any(String), contractorName: 'Patel Shuttering', trade: 'Shuttering', headcount: 4 },
        { contractorId: w.contractorId, contractorName: 'Ram Civil Works', trade: 'Helper', headcount: 2 },
        { contractorId: w.contractorId, contractorName: 'Ram Civil Works', trade: 'Plaster mason', headcount: 6 },
      ],
    });
    expect(p1).toMatchObject({ openBlockers: 1, materialChecks: 0, lastReport: { id: todayReport, date: TODAY } });
    // Seven days ending today, oldest first: reported today, yesterday (the replacement) and 3 days ago.
    expect(p1.days).toEqual([day(6), day(5), day(4), day(3), day(2), day(1), day(0)].map((d) => ({ date: d, reported: [day(0), day(1), day(3)].includes(d) })));
  });

  it('a draft is not a report and an unmarked site is not zero', async () => {
    const p2 = site(ok(await call(w.app, w.owner, 'GET', '/api/dashboard/site-day')), 'P-2');
    expect(p2.report).toMatchObject({ status: 'draft', docNo: null });
    expect(p2.direct).toBeNull();
    expect(p2.contractors).toBeNull();
    expect(p2.lastReport).toBeNull();
    expect(p2.days.filter((d: any) => d.reported)).toEqual([]);
  });

  it('lists the reports awaiting review and the open blockers for the office', async () => {
    const body = ok(await call(w.app, w.owner, 'GET', '/api/dashboard/site-day'));
    expect(body.review).toEqual([{ id: todayReport, docNo: 'DPR/26-27/00009', projectId: w.projectId, projectCode: 'P-1', reportDate: TODAY }]);
    expect(body.blockers).toEqual([expect.objectContaining({ dprId: todayReport, projectCode: 'P-1', category: 'material', description: 'Cement not received', hoursLost: '3.0' })]);
    expect(body.materialChecks).toEqual([]);
  });

  it('a past date shows that day, the replacement report and not the cancelled one', async () => {
    const body = ok(await call(w.app, w.owner, 'GET', `/api/dashboard/site-day?date=${day(1)}`));
    expect(body).toMatchObject({ date: day(1), isToday: false, reported: 1, peopleRecorded: 5 });
    const p1 = site(body, 'P-1');
    expect(p1.report).toEqual({ id: yesterdayReport, status: 'posted', docNo: 'DPR/26-27/00008' });
    expect(p1.direct).toBeNull();
    expect(p1.contractors).toMatchObject({ headcount: 5, firms: 1 });
    expect(p1.lastReport).toEqual({ id: yesterdayReport, date: day(1) });
    expect(p1.days.at(-1)).toEqual({ date: day(1), reported: true });
  });

  it('refuses a future date', async () => {
    const res = await call(w.app, w.owner, 'GET', `/api/dashboard/site-day?date=${day(-1)}`);
    expect(res.statusCode).toBe(400);
  });

  it('accountants read every site', async () => {
    const body = ok(await call(w.app, w.accountant, 'GET', '/api/dashboard/site-day'));
    expect(body.activeProjects).toBe(2);
    expect(body.review).toHaveLength(1);
  });

  it('a supervisor sees only the assigned site, no review list and no money', async () => {
    const res = await call(w.app, w.supervisor, 'GET', '/api/dashboard/site-day');
    const body = ok(res);
    expect(body.sites.map((s: any) => s.code)).toEqual(['P-1']);
    expect(body).toMatchObject({ activeProjects: 1, awaitingReview: null, review: null });
    expect(res.body).not.toMatch(/paise|rate|amount|wage/i);
  });

  it('a supervisor with no assigned project sees no site', async () => {
    const body = ok(await call(w.app, unassigned, 'GET', '/api/dashboard/site-day'));
    expect(body).toMatchObject({ activeProjects: 0, reported: 0, peopleRecorded: 0, sites: [], blockers: [], review: null });
  });

  it('a past date counts the blockers open on that day, including ones resolved since', async () => {
    const older = (await w.db.select({ id: dailyReports.id }).from(dailyReports).where(eq(dailyReports.docNo, 'DPR/26-27/00005')))[0]!.id;
    // Reported 3 days ago, resolved 2 days ago: closed before yesterday.
    await w.db.insert(dprHindrances).values({
      dprId: older, lineNo: 1, category: 'weather', description: 'Rain stopped work', hoursLost: '4',
      status: 'resolved', resolvedAt: new Date(`${day(2)}T12:00:00+05:30`), resolvedBy: w.owner.id,
    });
    // Reported yesterday, resolved today: it was open yesterday.
    await w.db.insert(dprHindrances).values({
      dprId: yesterdayReport, lineNo: 1, category: 'drawing', description: 'Drawing awaited', hoursLost: '2',
      status: 'resolved', resolvedAt: new Date(), resolvedBy: w.owner.id,
    });
    const past = ok(await call(w.app, w.owner, 'GET', `/api/dashboard/site-day?date=${day(1)}`));
    expect(past.blockers.map((b: any) => b.description)).toEqual(['Drawing awaited']);
    expect(past).toMatchObject({ openBlockers: 1, hoursLostOpen: 2 });
    expect(site(past, 'P-1').openBlockers).toBe(1);
    // Three days ago the rain blocker was open; resolved on a day means closed by the end of that day.
    const before = ok(await call(w.app, w.owner, 'GET', `/api/dashboard/site-day?date=${day(3)}`));
    expect(before.blockers.map((b: any) => b.description)).toEqual(['Rain stopped work']);
    // Today shows only what is open now.
    const now = ok(await call(w.app, w.owner, 'GET', '/api/dashboard/site-day'));
    expect(now.blockers.map((b: any) => b.description)).toEqual(['Cement not received']);
  });
});
