import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld | undefined;
const today = todayIst();
const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w!.app, actor, method, path, body);
async function worker(name: string) {
  return (await w!.db.insert(parties).values({ type: 'labour', name: 'Fictional ' + name, trade: 'Mason', dailyRatePaise: 80_000 }).returning({ id: parties.id }))[0]!.id;
}
const mark = (partyId: string, status: string, projectId = w!.projectId, date = today) =>
  go(w!.manager, 'PUT', `/api/projects/${projectId}/attendance/${date}`, { entries: [{ partyId, status }] }).then(r => ok(r));
const details = (id: string) => go(w!.manager, 'GET', '/api/dpr/' + id).then(r => ok(r));
const list = () => go(w!.manager, 'GET', '/api/dpr').then(r => ok(r));
const step = (id: string, action: string) => go(action === 'submit' ? w!.manager : w!.owner, 'POST', `/api/dpr/${id}/${action}`, action === 'reject' ? { comment: 'Fictional correction required' } : {}).then(r => ok(r));
async function draft(projectId = w!.projectId, reportDate = today) {
  const report = ok(await go(w!.manager, 'POST', '/api/dpr', {
    projectId, reportDate, weather: 'clear', manpower: [{ contractorId: w!.contractorId, trade: 'Mason', headcount: 3 }],
    work: [{ activity: 'Fictional daily wall progress' }], materials: [], hindrances: [],
  }), 201);
  ok(await upload(w!.app, w!.manager, { docType: 'dpr', docId: report.id }, { filename: 'fictional-progress.jpg', content: SAMPLE.jpeg }), 201);
  return report;
}
beforeEach(async () => { w = await billWorld(); }, 60_000);
afterEach(async () => { await w?.ctx.close(); w = undefined; });

describe('Draft DPR headline counts use the same attendance as detail', () => {
  it('counts present and half-day workers live, excludes absentees and isolates site and date', async () => {
    const first = await worker('present worker'), second = await worker('half-day worker');
    await mark(first, 'P'); await mark(second, 'H');
    await mark(await worker('absent worker'), 'A');
    await mark(await worker('other-site worker'), 'P', w!.otherProjectId);
    await mark(await worker('previous-day worker'), 'P', w!.projectId, yesterday);
    const report = await draft(), other = await draft(w!.otherProjectId), earlier = await draft(w!.projectId, yesterday);
    let reports = await list();
    expect(reports.find((d: { id: string }) => d.id === report.id).headcount).toBe(5);
    expect(reports.find((d: { id: string }) => d.id === other.id).headcount).toBe(4);
    expect(reports.find((d: { id: string }) => d.id === earlier.id).headcount).toBe(4);
    expect((await details(report.id)).totalHeadcount).toBe(5);
    await mark(first, 'A');
    reports = await list();
    expect(reports.find((d: { id: string }) => d.id === report.id).headcount).toBe(4);
    expect((await details(report.id)).totalHeadcount).toBe(4);
    expect(reports.find((d: { id: string }) => d.id === other.id).headcount).toBe(4);
  });

  it('freezes submitted and reviewed counts but resumes live attendance when a report is rejected', async () => {
    const first = await worker('first snapshot worker'), second = await worker('second snapshot worker');
    await mark(first, 'P'); await mark(second, 'H');
    const report = await draft();
    await step(report.id, 'submit');
    await mark(first, 'A');
    expect((await details(report.id)).totalHeadcount).toBe(5);
    expect((await list()).find((d: { id: string }) => d.id === report.id).headcount).toBe(5);
    await step(report.id, 'reject');
    expect((await details(report.id))).toMatchObject({ status: 'draft', totalHeadcount: 4 });
    expect((await list()).find((d: { id: string }) => d.id === report.id)).toMatchObject({ status: 'draft', headcount: 4 });
    await step(report.id, 'submit');
    await step(report.id, 'approve');
    await mark(second, 'A');
    expect((await details(report.id))).toMatchObject({ status: 'posted', totalHeadcount: 4 });
    expect((await list()).find((d: { id: string }) => d.id === report.id)).toMatchObject({ status: 'posted', headcount: 4 });
  });
});
