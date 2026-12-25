import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { bookedWorks, onSite, photo } from '../works/jobFixture.js';

/** Pass 12, 1.7: daily report work against the job's lines, a guide that is never billed. Fictional names. */
let w: VoucherWorld;
let phone = 9826017000;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const day = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

async function job() {
  ++phone;
  const { booking } = await bookedWorks(w, `Mrs A. Sharma ${phone} (fictional)`, String(phone), [
    { trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1450', ratePaise: 2_800 },
    { trade: 'flooring_tiling', description: 'Vitrified tiles, laying only', unit: 'sqft', qty: '400', ratePaise: 4_500 },
  ]);
  await onSite(w, w.supervisor.id, booking.projectId);
  const lines = ok(await go(w.manager, 'GET', `/api/bookings/${booking.id}/job-lines`)) as Array<{ id: string }>;
  return { booking, lines };
}
const report = (projectId: string, work: unknown[], n = 0) => ({ projectId, reportDate: day(n), weather: 'clear', manpower: [], work, materials: [], hindrances: [] });

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("daily report work on the job's lines (1.7)", () => {
  it('picking a line fills unit and name', async () => {
    const j = await job();
    // The day's context lists the site's job lines to pick from, with no rate.
    const ctx = ok(await go(w.supervisor, 'GET', `/api/projects/${j.booking.projectId}/dpr-context/${day(0)}`));
    expect(ctx.jobLines).toEqual([
      expect.objectContaining({ id: j.lines[0]!.id, lineNo: 1, trade: 'painting', description: 'Interior paint', unit: 'sqft', unitLabel: 'sq ft' }),
      expect.objectContaining({ id: j.lines[1]!.id, lineNo: 2, description: 'Vitrified tiles, laying only' }),
    ]);
    expect(JSON.stringify(ctx.jobLines)).not.toMatch(/paise|rate|amount/i);
    const dpr = ok(await go(w.supervisor, 'POST', '/api/dpr', report(j.booking.projectId, [{ activity: 'Painting: Interior paint', jobLineId: j.lines[0]!.id, qty: '300' }])), 201);
    expect(dpr.work[0]).toMatchObject({ activity: 'Painting: Interior paint', jobLineId: j.lines[0]!.id, qty: '300.000', uom: 'sq ft', jobLineNo: 1, jobLineDescription: 'Interior paint' });
    // A unit typed against the line is replaced by the line's own.
    const again = ok(await go(w.supervisor, 'PATCH', `/api/dpr/${dpr.id}`, { expectedUpdatedAt: dpr.updatedAt, work: [{ activity: 'Painting: Interior paint', jobLineId: j.lines[0]!.id, qty: '320', uom: 'sqm' }] }));
    expect(again.work[0]).toMatchObject({ qty: '320.000', uom: 'sq ft' });
  });

  it('a line of another booking is refused', async () => {
    const mine = await job();
    const theirs = await job();
    const res = await go(w.supervisor, 'POST', '/api/dpr', report(mine.booking.projectId, [{ activity: 'Painting', jobLineId: theirs.lines[0]!.id, qty: '10' }]));
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('UNKNOWN_REFERENCE');
  });

  it('the scope shows the daily report figure apart from measured', async () => {
    const j = await job();
    const dpr = ok(await go(w.supervisor, 'POST', '/api/dpr', report(j.booking.projectId, [{ activity: 'Painting: Interior paint', jobLineId: j.lines[0]!.id, qty: '300' }])), 201);
    await photo(w, w.supervisor, 'dpr', dpr.id);
    ok(await go(w.supervisor, 'POST', `/api/dpr/${dpr.id}/submit`, {}));
    const scope = ok(await go(w.supervisor, 'GET', `/api/jobs/${j.booking.id}/scope`));
    expect(scope.lines[0]).toMatchObject({ fromReportsQty: '300.000', measuredQty: '0.000' });
    expect(scope.lines[1]).toMatchObject({ fromReportsQty: '0.000' });
  });

  it('a draft report is not counted', async () => {
    const j = await job();
    ok(await go(w.supervisor, 'POST', '/api/dpr', report(j.booking.projectId, [{ activity: 'Painting: Interior paint', jobLineId: j.lines[0]!.id, qty: '300' }], 1)), 201);
    const scope = ok(await go(w.supervisor, 'GET', `/api/jobs/${j.booking.id}/scope`));
    expect(scope.lines[0]).toMatchObject({ fromReportsQty: '0.000' });
  });
});
