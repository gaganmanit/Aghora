import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attendance, attendanceShares } from '../db/schema/labour.js';
import { journalEntries } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { parties, projects } from '../db/schema/masters.js';
import { billWorld, call, entryLines, type BillWorld, type Signed } from '../test/fixtures.js';
import { labourRegister } from './register.js';

/** Pass 12, 3.4: half a day on each of two jobs, paid once. Fictional names and rates. */
let w: BillWorld;
let jobB: string;
let jobC: string;
let n = 0;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const refused = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
  return JSON.parse(res.body);
};
const mark = (projectId: string, date: string, partyId: string, status: 'P' | 'H' | 'A') =>
  go(w.manager, 'PUT', `/api/projects/${projectId}/attendance/${date}`, { entries: [{ partyId, status, otHours: '0' }] });

async function labourer() {
  const [p] = await w.db.insert(parties).values({ type: 'labour', name: `Suresh ${++n} (fictional)`, dailyRatePaise: 80_000 }).returning({ id: parties.id });
  return p!.id;
}
async function postedSheet(projectId: string, from: string, to: string) {
  const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId, from, to }), 201);
  ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/wage-sheets/${sheet.id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheet.id}/approve`, {}));
}

beforeAll(async () => {
  w = await billWorld();
  const project = async (code: string) => (await w.db.insert(projects).values({ code, name: `Fictional ${code}`, type: 'turnkey', siteAddress: 'Bhopal (fictional)', stateCode: '23' }).returning({ id: projects.id }))[0]!.id;
  jobB = await project('JOB-B');
  jobC = await project('JOB-C');
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('half a day on each of two jobs (3.4)', () => {
  it('half on A and half on B pays one day', async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-02', suresh, 'H'));
    const res = ok(await mark(jobB, '2026-03-02', suresh, 'H'));
    expect(res.shared).toEqual([expect.objectContaining({ partyId: suresh, paidOnProjectId: w.projectId, message: 'Half here and half on P-1: paid once on P-1' })]);
    const rows = await w.db.select().from(attendance).where(eq(attendance.partyId, suresh));
    expect(rows).toEqual([expect.objectContaining({ projectId: w.projectId, status: 'P' })]);
    const [share] = await w.db.select().from(attendanceShares).where(eq(attendanceShares.attendanceId, rows[0]!.id));
    expect(share).toMatchObject({ projectId: jobB });
    // One more full day on A, then A's sheet: two days paid, ₹1,600; half of the shared day (₹400) on B.
    ok(await mark(w.projectId, '2026-03-03', suresh, 'P'));
    const sheet = await postedSheet(w.projectId, '2026-03-02', '2026-03-03');
    const line = sheet.lines.find((l: { partyId: string }) => l.partyId === suresh);
    expect(line).toMatchObject({ presentDays: 2, halfDays: 0, amountPaise: 160_000 });
    const [je] = await w.db.select().from(journalEntries).where(and(eq(journalEntries.sourceType, 'wage_sheet'), eq(journalEntries.sourceId, sheet.id)));
    const lines = await entryLines(w.db, je!.id);
    const wages = lines.filter((l) => l.code === '5200');
    expect(wages).toEqual(expect.arrayContaining([
      expect.objectContaining({ projectId: jobB, debit: 40_000 }),
      expect.objectContaining({ projectId: w.projectId, debit: sheet.totalPaise - 40_000 }),
    ]));
    expect(wages.reduce((s, l) => s + l.debit, 0)).toBe(sheet.totalPaise);
  });

  it('marked from the screen, which showed no row here, the half is shared', async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-13', suresh, 'H'));
    // The attendance screen sends what it showed for this job: no row (expected null).
    const res = ok(await go(w.manager, 'PUT', `/api/projects/${jobB}/attendance/2026-03-13`, { entries: [{ partyId: suresh, status: 'H', otHours: '0', expected: null }] }));
    expect(res.shared).toEqual([expect.objectContaining({ partyId: suresh, paidOnProjectId: w.projectId })]);
    // A screen that showed a row here which is gone is still refused as changed.
    const other = await labourer();
    refused(await go(w.manager, 'PUT', `/api/projects/${jobB}/attendance/2026-03-13`, { entries: [{ partyId: other, status: 'P', otHours: '0', expected: { status: 'P', otHours: '0', taskId: null } }] }), 409, 'ATTENDANCE_CHANGED');
  });

  it('a third row is refused', async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-05', suresh, 'H'));
    ok(await mark(jobB, '2026-03-05', suresh, 'H'));
    const res = refused(await mark(jobC, '2026-03-05', suresh, 'H'), 409, 'ATTENDANCE_MORE_THAN_A_DAY');
    expect(res.message).toMatch(/^Suresh \d+ \(fictional\) already has a full day on P-1 for 2026-03-05\.$/);
  });

  it('two full days are refused', async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-06', suresh, 'P'));
    refused(await mark(jobB, '2026-03-06', suresh, 'H'), 409, 'ATTENDANCE_MORE_THAN_A_DAY');
    refused(await mark(jobB, '2026-03-06', suresh, 'P'), 409, 'ATTENDANCE_MORE_THAN_A_DAY');
    const other = await labourer();
    ok(await mark(w.projectId, '2026-03-06', other, 'H'));
    refused(await mark(jobB, '2026-03-06', other, 'P'), 409, 'ATTENDANCE_MORE_THAN_A_DAY');
    // Absent on A and marked on B is the old conflict.
    const third = await labourer();
    ok(await mark(w.projectId, '2026-03-06', third, 'A'));
    refused(await mark(jobB, '2026-03-06', third, 'H'), 409, 'ATTENDANCE_CONFLICT');
  });

  it('a row on a wage sheet cannot be shared', async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-09', suresh, 'H'));
    ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: '2026-03-09', to: '2026-03-09' }), 201);
    refused(await mark(jobB, '2026-03-09', suresh, 'H'), 409, 'ATTENDANCE_LOCKED');
  });

  it('the register shows both halves', async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-10', suresh, 'H'));
    ok(await mark(jobB, '2026-03-10', suresh, 'H'));
    await postedSheet(w.projectId, '2026-03-10', '2026-03-10');
    const r = await labourRegister(w.db, { from: '2026-03-10', to: '2026-03-10' });
    expect(r.rows.find((x) => x.partyId === suresh)).toMatchObject({ days: '1', sites: ['P-1', 'JOB-B (half day)'] });
  });

  it('the muster of each job says where the day is paid', async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-11', suresh, 'H'));
    ok(await mark(jobB, '2026-03-11', suresh, 'H'));
    const a = ok(await go(w.manager, 'GET', `/api/projects/${w.projectId}/attendance?from=2026-03-11&to=2026-03-11`));
    expect(a.labourers.find((l: { partyId: string }) => l.partyId === suresh).days['2026-03-11']).toMatchObject({ status: 'P', halfOn: { projectCode: 'JOB-B' } });
    const b = ok(await go(w.manager, 'GET', `/api/projects/${jobB}/attendance?from=2026-03-11&to=2026-03-11`));
    expect(b.labourers.find((l: { partyId: string }) => l.partyId === suresh).days['2026-03-11']).toMatchObject({ status: 'H', paidOn: { projectCode: 'P-1' }, locked: true });
  });

  it("removing the share turns A's row back to H", async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-12', suresh, 'H'));
    ok(await mark(jobB, '2026-03-12', suresh, 'H'));
    ok(await go(w.manager, 'POST', `/api/projects/${jobB}/attendance/2026-03-12/shares/${suresh}/remove`, {}));
    const rows = await w.db.select().from(attendance).where(eq(attendance.partyId, suresh));
    expect(rows).toEqual([expect.objectContaining({ projectId: w.projectId, status: 'H' })]);
    expect(await w.db.select().from(attendanceShares).where(eq(attendanceShares.attendanceId, rows[0]!.id))).toEqual([]);
  });

  it("review M-6: marking A's shared row absent takes B's half off with an audit row and a note", async () => {
    const suresh = await labourer();
    ok(await mark(w.projectId, '2026-03-13', suresh, 'H'));
    ok(await mark(jobB, '2026-03-13', suresh, 'H'));
    const res = ok(await mark(w.projectId, '2026-03-13', suresh, 'A'));
    expect(res.shared).toEqual([expect.objectContaining({ partyId: suresh, message: 'Marked A here, so the half day on JOB-B is taken off' })]);
    const rows = await w.db.select().from(attendance).where(eq(attendance.partyId, suresh));
    expect(rows).toEqual([expect.objectContaining({ projectId: w.projectId, status: 'A' })]);
    expect(await w.db.select().from(attendanceShares).where(eq(attendanceShares.attendanceId, rows[0]!.id))).toEqual([]);
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'attendance'), eq(auditLog.entityId, rows[0]!.id), eq(auditLog.action, 'unshare')));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ status: 'A' });
  });
});
