import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { quotationLines } from '../db/schema/sales.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { setSetting } from '../masters/settings.js';
import { createJobLines, jobLinesOf } from './jobLines.js';
import { bookedTurnkey, bookedWorks, JOB_FIXTURE_LINES as LINES } from '../test/worksJobs.js';

/** Pass 12, 1.1: the booking's own copy of the quoted lines. Fictional names and rates. */
let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('the job lines of a works booking (1.1)', () => {
  it('converting a three-line works quotation makes three job lines', async () => {
    const { quotation, booking } = await bookedWorks(w, 'Mrs A. Sharma (fictional)', '9826001101');
    const quoted = await w.db.select().from(quotationLines).where(eq(quotationLines.quotationId, quotation.id));
    const lines = await jobLinesOf(w.db, booking.id);
    expect(lines.map((l) => l.lineNo)).toEqual([1, 2, 3]);
    for (const l of lines) {
      const q = quoted.find((x) => x.lineNo === l.lineNo)!;
      expect(l).toMatchObject({
        source: 'quoted', quotationLineId: q.id, extraLineId: null, trade: q.trade, description: q.description, unit: q.unit,
        qty: Number(q.qty).toFixed(3), agreedQty: Number(q.qty).toFixed(3), ratePaise: q.ratePaise, costRatePaise: q.costRatePaise, sac: q.sac, gstBps: q.gstBps, amountPaise: q.amountPaise,
      });
    }
  });

  it('a turnkey booking has no job lines', async () => {
    const { booking: b } = await bookedTurnkey(w, 'Mr B. Verma (fictional)', '9826001102');
    expect(await jobLinesOf(w.db, b.id)).toEqual([]);
    const res = await go(w.accountant, 'GET', `/api/bookings/${b.id}/job-lines`);
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('JOB_NOT_WORKS');
  });

  it('converting twice adds none', async () => {
    const { booking } = await bookedWorks(w, 'Mr C. Joshi (fictional)', '9826001103');
    expect(await w.db.transaction((tx) => createJobLines(tx, booking.id))).toBe(0);
    expect(await jobLinesOf(w.db, booking.id)).toHaveLength(3);
  });

  it('revising the quotation after booking leaves the job lines alone', async () => {
    const { quotation, booking } = await bookedWorks(w, 'Ms D. Rao (fictional)', '9826001104');
    const before = await jobLinesOf(w.db, booking.id);
    // A revision of the booked quotation with a changed quantity and rate.
    const res = await go(w.accountant, 'POST', `/api/quotations/${quotation.id}/revise`, {});
    if (res.statusCode === 201 || res.statusCode === 200) {
      const rev = res.json();
      ok(await go(w.accountant, 'PATCH', `/api/quotations/${rev.id}`, { lines: LINES.map((l, i) => (i === 2 ? { ...l, qty: '5000', ratePaise: 2_800 } : l)) }));
    }
    // Whether or not a booked quotation may be revised, its lines and the list do not move the job's lines.
    await w.db.update(quotationLines).set({ qty: '9999.000', ratePaise: 9_999 }).where(eq(quotationLines.quotationId, quotation.id));
    expect(await jobLinesOf(w.db, booking.id)).toEqual(before);
  });

  it('the accountant sees no cost; the manager does', async () => {
    const { booking } = await bookedWorks(w, 'Mr E. Khan (fictional)', '9826001105');
    const acc = ok(await go(w.accountant, 'GET', `/api/bookings/${booking.id}/job-lines`));
    expect(acc).toHaveLength(3);
    for (const l of acc) {
      expect(l).not.toHaveProperty('costRatePaise');
      expect(l).not.toHaveProperty('marginBps');
      expect(l).toHaveProperty('ratePaise');
    }
    const mgr = ok(await go(w.manager, 'GET', `/api/bookings/${booking.id}/job-lines`));
    for (const l of mgr) {
      expect(l).toHaveProperty('costRatePaise');
      expect(l).toHaveProperty('marginBps');
    }
  });

  it('a supervisor gets 403', async () => {
    const { booking } = await bookedWorks(w, 'Mrs F. Gupta (fictional)', '9826001106');
    const res = await go(w.supervisor, 'GET', `/api/bookings/${booking.id}/job-lines`);
    expect(res.statusCode).toBe(403);
  });
});
