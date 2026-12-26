import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { bookedTurnkey, bookedWorks, onSite, photo } from '../test/worksJobs.js';

/** Pass 12, 1.6: the supervisor's Job screen, with no money. Fictional names and rates. */
let w: VoucherWorld;
let phone = 9826016000;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const LINES = [
  { trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1450', ratePaise: 2_800, measures: [{ place: 'Hall', length: '50', height: '10' }, { place: 'Bedroom 1', length: '95', height: '10' }] },
  { trade: 'flooring_tiling', description: 'Floor tiles, laying only', unit: 'sqft', qty: '600', ratePaise: 4_500 },
];
const keys = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(keys) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);

async function job(onMySite = true) {
  ++phone;
  const { booking } = await bookedWorks(w, `Mr C. Joshi ${phone} (fictional)`, String(phone), LINES);
  if (onMySite) await onSite(w, w.supervisor.id, booking.projectId);
  return booking as { id: string; projectId: string; bookingNo: string };
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("the supervisor's Job screen (1.6)", () => {
  it('the scope has no rate or amount field', async () => {
    const b = await job();
    const lines = ok(await go(w.manager, 'GET', `/api/bookings/${b.id}/job-lines`));
    const m = ok(await go(w.supervisor, 'POST', '/api/job-measurements', { bookingId: b.id, measuredOn: today, requestId: randomUUID(), rows: [{ jobLineId: lines[0].id, place: 'Hall', length: '30', height: '10' }] }), 201);
    await photo(w, w.supervisor, 'job_measurement', m.id);
    ok(await go(w.supervisor, 'POST', `/api/job-measurements/${m.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/approve`, {}));
    const scope = ok(await go(w.supervisor, 'GET', `/api/jobs/${b.id}/scope`));
    expect(keys(scope).filter((k) => /paise|rate|amount|cost|bill/i.test(k))).toEqual([]);
    expect(scope).toMatchObject({ bookingId: b.id, bookingNo: b.bookingNo, siteAddress: 'Kolar Road, Bhopal', clientName: 'Mr Verma' });
    expect(scope.lines).toEqual([
      expect.objectContaining({ lineNo: 1, trade: 'painting', description: 'Interior paint', unit: 'sqft', agreedQty: '1450.000', measuredQty: '300.000', waitingQty: '0.000', places: ['Hall', 'Bedroom 1'] }),
      expect.objectContaining({ lineNo: 2, trade: 'flooring_tiling', agreedQty: '600.000', measuredQty: '0.000', places: [] }),
    ]);
    expect(scope.extras).toEqual([]);
    // The office reads the same body.
    expect(keys(ok(await go(w.owner, 'GET', `/api/jobs/${b.id}/scope`))).filter((k) => /paise|rate|amount|cost|bill/i.test(k))).toEqual([]);
  });

  it("another site's job is 404 to a supervisor", async () => {
    const b = await job(false);
    expect((await go(w.supervisor, 'GET', `/api/jobs/${b.id}/scope`)).statusCode).toBe(404);
    expect((await go(w.accountant, 'GET', `/api/jobs/${b.id}/scope`)).statusCode).toBe(200);
  });

  it("the list shows only the supervisor's jobs", async () => {
    const mine = await job();
    const theirs = await job(false);
    const list = ok(await go(w.supervisor, 'GET', '/api/jobs'));
    const ids = list.map((j: { bookingId: string }) => j.bookingId);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
    expect(list.find((j: { bookingId: string }) => j.bookingId === mine.id)).toMatchObject({ clientName: 'Mr Verma', trades: ['painting', 'flooring_tiling'], lines: 2, measuredLines: 0 });
    expect(keys(list).filter((k) => /paise|rate|amount|cost|bill/i.test(k))).toEqual([]);
    const office = ok(await go(w.accountant, 'GET', '/api/jobs')).map((j: { bookingId: string }) => j.bookingId);
    expect(office).toEqual(expect.arrayContaining([mine.id, theirs.id]));
  });

  it('a cancelled booking is not a job', async () => {
    const b = await job();
    ok(await go(w.owner, 'POST', `/api/bookings/${b.id}/cancel`, { reason: 'Client changed plans' }));
    expect(ok(await go(w.accountant, 'GET', '/api/jobs')).map((j: { bookingId: string }) => j.bookingId)).not.toContain(b.id);
    expect((await go(w.accountant, 'GET', `/api/jobs/${b.id}/scope`)).statusCode).toBe(404);
  });

  it('a turnkey booking is not a job', async () => {
    const { booking } = await bookedTurnkey(w, 'Ms D. Rao (fictional)', String(++phone));
    expect(ok(await go(w.accountant, 'GET', '/api/jobs')).map((j: { bookingId: string }) => j.bookingId)).not.toContain(booking.id);
    const res = await go(w.accountant, 'GET', `/api/jobs/${booking.id}/scope`);
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('JOB_NOT_WORKS');
  });
});
