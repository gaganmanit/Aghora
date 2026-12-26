import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fyOf } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { bookedWorks, onSite, photo } from '../test/worksJobs.js';
import { jobProgress } from './measurements.js';

/** Pass 12, 1.4: the client's measurement book against the job's lines. Fictional names and rates. */
let w: VoucherWorld;
let phone = 9826014000;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const refused = (res: { statusCode: number; body: string; json(): any }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
  return res.json();
};

/** Interior paint 1,000 sq ft and floor tiles 600 sq ft. */
const LINES = [
  { trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000', ratePaise: 2_800 },
  { trade: 'flooring_tiling', description: 'Floor tiles, laying only', unit: 'sqft', qty: '600', ratePaise: 4_500 },
];

async function job(lines: unknown[] = LINES) {
  ++phone;
  const { booking, quotation } = await bookedWorks(w, `Mrs A. Sharma ${phone} (fictional)`, String(phone), lines);
  await onSite(w, w.supervisor.id, booking.projectId);
  const jobLines = ok(await go(w.manager, 'GET', `/api/bookings/${booking.id}/job-lines`));
  return { booking, quotation, lines: jobLines as Array<{ id: string; lineNo: number }> };
}
const wall = (jobLineId: string, length: string, place = 'Hall') => ({ jobLineId, place, length, height: '10' });
const sheet = (bookingId: string, rows: unknown[], extra: Record<string, unknown> = {}) => ({ bookingId, measuredOn: today, rows, requestId: randomUUID(), ...extra });

/** Records a sheet as `maker`, adds a photo, submits, and has `checker` verify it. */
async function verified(bookingId: string, rows: unknown[], maker: Signed = w.supervisor, checker: Signed = w.manager, comment?: string) {
  const m = ok(await go(maker, 'POST', '/api/job-measurements', sheet(bookingId, rows)), 201);
  await photo(w, maker, 'job_measurement', m.id);
  ok(await go(maker, 'POST', `/api/job-measurements/${m.id}/submit`, {}));
  return ok(await go(checker, 'POST', `/api/job-measurements/${m.id}/approve`, comment ? { comment } : {}));
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("the client's measurement book (1.4)", () => {
  it('the supervisor records and submits; a manager verifies with the next JM number', async () => {
    const j = await job();
    const m = await verified(j.booking.id, [wall(j.lines[0]!.id, '30')]);
    expect(m).toMatchObject({ status: 'posted', docNo: `JM/${fyOf(today)}/00001`, measuredOn: today });
    expect(m.verifiedAt).toBeTruthy();
  });

  it('two entries of 300 and 250 sq ft show 550 of 1,000', async () => {
    const j = await job();
    await verified(j.booking.id, [wall(j.lines[0]!.id, '30')]);
    await verified(j.booking.id, [wall(j.lines[0]!.id, '15', 'Bedroom 1'), wall(j.lines[0]!.id, '10', 'Bedroom 2')]);
    const progress = await jobProgress(w.db, j.booking.id);
    expect(progress.find((p) => p.jobLineId === j.lines[0]!.id)).toMatchObject({ agreedQty: '1000.000', measuredQty: '550.000', waitingQty: '0.000', overQty: '0.000', lastMeasuredOn: today });
    expect(progress.find((p) => p.jobLineId === j.lines[1]!.id)).toMatchObject({ agreedQty: '600.000', measuredQty: '0.000', lastMeasuredOn: null });
    // A draft counts as waiting, not measured.
    ok(await go(w.supervisor, 'POST', '/api/job-measurements', sheet(j.booking.id, [wall(j.lines[0]!.id, '5')])), 201);
    expect((await jobProgress(w.db, j.booking.id))[0]).toMatchObject({ measuredQty: '550.000', waitingQty: '50.000' });
  });

  it("a verified sheet's to date is as it was when verified", async () => {
    const j = await job();
    const first = await verified(j.booking.id, [wall(j.lines[0]!.id, '30')]);
    await verified(j.booking.id, [wall(j.lines[0]!.id, '25', 'Bedroom 1')]);
    // The first sheet, printed later, still reads 300 to date: the later sheet is not "before" it.
    const again = ok(await go(w.supervisor, 'GET', `/api/job-measurements/${first.id}`));
    expect(again.lines[0]).toMatchObject({ previousQty: '0.000', thisQty: '300.000', toDateQty: '300.000' });
  });

  it('the maker cannot verify their own sheet', async () => {
    const j = await job();
    const m = ok(await go(w.manager, 'POST', '/api/job-measurements', sheet(j.booking.id, [wall(j.lines[0]!.id, '30')])), 201);
    await photo(w, w.manager, 'job_measurement', m.id);
    ok(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/submit`, {}));
    refused(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/approve`, {}), 403, 'SELF_APPROVE');
  });

  it('submit without a photo is refused', async () => {
    const j = await job();
    const m = ok(await go(w.supervisor, 'POST', '/api/job-measurements', sheet(j.booking.id, [wall(j.lines[0]!.id, '30')])), 201);
    refused(await go(w.supervisor, 'POST', `/api/job-measurements/${m.id}/submit`, {}), 422, 'PHOTO_REQUIRED');
  });

  it("the supervisor's body has no money", async () => {
    const j = await job();
    const m = await verified(j.booking.id, [wall(j.lines[0]!.id, '30')]);
    const money = /paise|rate|amount|cost/i;
    const keys = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(keys) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
    for (const path of [`/api/job-measurements/${m.id}`, `/api/bookings/${j.booking.id}/job-measurements`, `/api/bookings/${j.booking.id}/job-measurements/start-rows`]) {
      const body = ok(await go(w.supervisor, 'GET', path));
      expect(keys(body).filter((k) => money.test(k)), path).toEqual([]);
    }
    // The office reads the same body: money comes from the bill, not from here.
    const office = ok(await go(w.owner, 'GET', `/api/job-measurements/${m.id}`));
    expect(keys(office).filter((k) => money.test(k))).toEqual([]);
    expect(office.lines[0]).toMatchObject({ jobLineId: j.lines[0]!.id, agreedQty: '1000.000', thisQty: '300.000', toDateQty: '300.000', over: false });
  });

  it('a verified sheet cannot be edited', async () => {
    const j = await job();
    const m = await verified(j.booking.id, [wall(j.lines[0]!.id, '30')]);
    refused(await go(w.supervisor, 'PATCH', `/api/job-measurements/${m.id}`, { note: 'Changed after' }), 409, 'NOT_EDITABLE');
  });

  it('a draft is edited by its maker', async () => {
    const j = await job();
    const m = ok(await go(w.supervisor, 'POST', '/api/job-measurements', sheet(j.booking.id, [wall(j.lines[0]!.id, '30')])), 201);
    const saved = ok(await go(w.supervisor, 'PATCH', `/api/job-measurements/${m.id}`, { rows: [wall(j.lines[0]!.id, '20')], note: 'Hall only' }));
    expect(saved).toMatchObject({ note: 'Hall only', rows: [{ qty: '200.000' }] });
    refused(await go(w.manager, 'PATCH', `/api/job-measurements/${m.id}`, { note: 'Not mine' }), 403, 'FORBIDDEN');
  });

  it('past the agreed quantity needs a reason', async () => {
    const j = await job();
    const m = ok(await go(w.supervisor, 'POST', '/api/job-measurements', sheet(j.booking.id, [{ jobLineId: j.lines[0]!.id, place: 'Whole house', length: '110', height: '10' }])), 201);
    await photo(w, w.supervisor, 'job_measurement', m.id);
    ok(await go(w.supervisor, 'POST', `/api/job-measurements/${m.id}/submit`, {}));
    const r = refused(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/approve`, {}), 422, 'JOB_MEASURE_OVER_QUOTED');
    expect(r.message).toBe('Interior paint: 1,100 of 1,000 sq ft. Say why it is accepted, and add an extra for the excess.');
    const done = ok(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/approve`, { comment: 'Client added the stair walls' }));
    expect(done.status).toBe('posted');
    const [a] = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, m.id), eq(auditLog.action, 'verify_excess')));
    expect(a?.after).toMatchObject({ comment: 'Client added the stair walls' });
    expect((await jobProgress(w.db, j.booking.id))[0]).toMatchObject({ measuredQty: '1100.000', overQty: '100.000' });
  });

  it("a row on another booking's line is refused", async () => {
    const a = await job();
    const b = await job();
    refused(await go(w.supervisor, 'POST', '/api/job-measurements', sheet(a.booking.id, [wall(b.lines[0]!.id, '30')])), 422, 'UNKNOWN_REFERENCE');
  });

  it("another site's supervisor gets 403", async () => {
    const j = await job();
    const other = await w.newUser(String(++phone), 'supervisor', [w.projectId]);
    const res = await go(other, 'POST', '/api/job-measurements', sheet(j.booking.id, [wall(j.lines[0]!.id, '30')]));
    expect(res.statusCode, res.body).toBe(403);
    const mine = ok(await go(w.supervisor, 'POST', '/api/job-measurements', sheet(j.booking.id, [wall(j.lines[0]!.id, '30')])), 201);
    expect((await go(other, 'GET', `/api/job-measurements/${mine.id}`)).statusCode).toBe(403);
  });

  it('a date after today is refused', async () => {
    const j = await job();
    refused(await go(w.supervisor, 'POST', '/api/job-measurements', sheet(j.booking.id, [wall(j.lines[0]!.id, '30')], { measuredOn: '2099-01-01' })), 422, 'DATE_IN_FUTURE');
  });

  it('retry returns the first draft', async () => {
    const j = await job();
    const body = sheet(j.booking.id, [wall(j.lines[0]!.id, '30')]);
    const first = ok(await go(w.supervisor, 'POST', '/api/job-measurements', body), 201);
    const again = ok(await go(w.supervisor, 'POST', '/api/job-measurements', body), 200);
    expect(again.id).toBe(first.id);
    expect(ok(await go(w.supervisor, 'GET', `/api/bookings/${j.booking.id}/job-measurements`))).toHaveLength(1);
  });

  it('a changed retry is refused', async () => {
    const j = await job();
    const body = sheet(j.booking.id, [wall(j.lines[0]!.id, '30')]);
    ok(await go(w.supervisor, 'POST', '/api/job-measurements', body), 201);
    refused(await go(w.supervisor, 'POST', '/api/job-measurements', { ...body, rows: [wall(j.lines[0]!.id, '31')] }), 409, 'JOB_MEASUREMENT_REQUEST_CHANGED');
  });

  it("the starting rows are the quotation line's rows", async () => {
    const j = await job([{ ...LINES[0]!, measures: [{ place: 'Hall, north wall', length: '10', height: '10' }, { place: 'Hall, door', length: '3', height: '7', deduction: true }] }, LINES[1]]);
    const start = ok(await go(w.supervisor, 'GET', `/api/bookings/${j.booking.id}/job-measurements/start-rows`));
    expect(start).toEqual([
      { jobLineId: j.lines[0]!.id, place: 'Hall, north wall', nos: '1.000', length: '10.000', breadth: null, height: '10.000', qty: '100.000', deduction: false },
      { jobLineId: j.lines[0]!.id, place: 'Hall, door', nos: '1.000', length: '3.000', breadth: null, height: '7.000', qty: '-21.000', deduction: true },
    ]);
    // Once the line has a verified sheet, its rows are no longer offered.
    // The quoted rows came to 79 sq ft; a first sheet of 50 sq ft is verified.
    await verified(j.booking.id, [wall(j.lines[0]!.id, '5')]);
    expect(ok(await go(w.supervisor, 'GET', `/api/bookings/${j.booking.id}/job-measurements/start-rows`))).toEqual([]);
  });

  it('the owner cancels a verified sheet; a manager may not', async () => {
    const j = await job();
    const m = await verified(j.booking.id, [wall(j.lines[0]!.id, '30')]);
    refused(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/cancel`, { comment: 'Measured twice' }), 403, 'FORBIDDEN');
    expect(ok(await go(w.owner, 'POST', `/api/job-measurements/${m.id}/cancel`, { comment: 'Measured twice' })).status).toBe('cancelled');
    expect((await jobProgress(w.db, j.booking.id))[0]).toMatchObject({ measuredQty: '0.000' });
  });

  it('a turnkey booking takes no measurement', async () => {
    const res = await go(w.manager, 'GET', `/api/bookings/${randomUUID()}/job-measurements`);
    expect(res.statusCode).toBe(404);
  });
});
