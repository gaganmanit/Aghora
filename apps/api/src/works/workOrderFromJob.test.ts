import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { jobLines } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';
import { bookedWorks, onSite, photo } from '../test/worksJobs.js';

/** Pass 12, 4.2 (research C2): a work order from the job's lines, and the client's measurement copied into his book. Fictional names and rates. */
let w: BillWorld;
let phone = 9826044000;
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

/** Interior paint 1,000 sq ft (our cost ₹12), floor tiles 600 sq ft (₹30), skirting 100 rft (no cost). */
const LINES = [
  { trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000', ratePaise: 2_800 },
  { trade: 'flooring_tiling', description: 'Floor tiles, laying only', unit: 'sqft', qty: '600', ratePaise: 4_500 },
  { trade: 'flooring_tiling', description: 'Tile skirting', unit: 'rft', qty: '100', ratePaise: 6_000 },
];

let painter: string;
let card: { id: string; items: Array<{ id: string; description: string }> };
const item = (description: string) => card.items.find((i) => i.description === description)!.id;

async function job() {
  ++phone;
  const { booking } = await bookedWorks(w, `Mrs A. Sharma ${phone} (fictional)`, String(phone), LINES);
  await onSite(w, w.supervisor.id, booking.projectId);
  const lines = ok(await go(w.manager, 'GET', `/api/bookings/${booking.id}/job-lines`)) as Array<{ id: string; lineNo: number }>;
  await w.db.update(jobLines).set({ costRatePaise: 1_200 }).where(eq(jobLines.id, lines[0]!.id));
  await w.db.update(jobLines).set({ costRatePaise: 3_000 }).where(eq(jobLines.id, lines[1]!.id));
  return { booking, lines };
}

const order = (lines: unknown[], extra: Record<string, unknown> = {}) => ({ contractorId: painter, contractModel: 'labour_only', title: 'Paint and tiles (fictional)', woDate: today, retentionBps: 500, lines, ...extra });

async function issue(woId: string) {
  ok(await go(w.manager, 'POST', `/api/work-orders/${woId}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/work-orders/${woId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/work-orders/${woId}/approve`, {}));
}

async function verifiedSheet(bookingId: string, rows: unknown[]) {
  const m = ok(await go(w.supervisor, 'POST', '/api/job-measurements', { bookingId, measuredOn: today, rows, requestId: randomUUID() }), 201);
  await photo(w, w.supervisor, 'job_measurement', m.id);
  ok(await go(w.supervisor, 'POST', `/api/job-measurements/${m.id}/submit`, {}));
  return ok(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/approve`, {}));
}

beforeAll(async () => {
  w = await billWorld();
  painter = await contractor(w, 'Anil Painting Labour (fictional)', 'AAAPA1111A');
  card = ok(await go(w.accountant, 'POST', '/api/rate-cards', {
    contractorId: painter, title: 'Finishing rates (fictional)', validFrom: '2026-11-01',
    items: [
      { description: 'Emulsion two coats', uom: 'sqft', measureType: 'area', ratePaise: 1_000, gstBps: 0, trade: 'painting' },
      { description: 'Tile laying', uom: 'sqm', measureType: 'area', ratePaise: 40_000, gstBps: 0, trade: 'flooring_tiling' },
      { description: 'Skirting by count', uom: 'nos', measureType: 'count', ratePaise: 5_000, gstBps: 0, trade: 'flooring_tiling' },
    ],
  }), 201);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('a work order from the job (4.2)', () => {
  it('two ticked lines give a work order with two linked items', async () => {
    const j = await job();
    const wo = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([
      { jobLineId: j.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '1000' },
      // ₹400 a sq m is about ₹37 a sq ft, above our ₹30: needs a reason.
      { jobLineId: j.lines[1]!.id, rateItemId: item('Tile laying'), qty: '55.74', overCostReason: 'Only tiler free this month' },
    ])), 201);
    expect(wo).toMatchObject({ projectId: j.booking.projectId, contractorId: painter, status: 'draft', rateCardId: card.id });
    expect(wo.items.map((i: { jobLineId: string; jobLineNo: number; jobLineDescription: string }) => [i.jobLineId, i.jobLineNo, i.jobLineDescription])).toEqual([
      [j.lines[0]!.id, 1, 'Interior paint'],
      [j.lines[1]!.id, 2, 'Floor tiles, laying only'],
    ]);
  });

  it('a rate above cost needs a reason and then saves', async () => {
    const j = await job();
    const line = { jobLineId: j.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '1000', ratePaise: 1_400 };
    const r = refused(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([line])), 422, 'WO_RATE_ABOVE_COST_REASON');
    expect(r.message).toBe('Line 1 (Interior paint): his rate ₹14.00 per sq ft is above our cost ₹12.00 per sq ft. Say why it is agreed (5 to 300 characters), or lower the rate.');
    const wo = ok(await go(w.owner, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([{ ...line, overCostReason: 'Rush job before Diwali' }])), 201);
    expect(wo.items[0]).toMatchObject({ ratePaise: 1_400, overCostReason: 'Rush job before Diwali' });
  });

  it('different units skip the cost check', async () => {
    const j = await job();
    // Skirting is in rft; his item is by count: no check, even at any rate.
    ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([{ jobLineId: j.lines[2]!.id, rateItemId: item('Skirting by count'), qty: '40', ratePaise: 900_000 }])), 201);
  });

  it('a job line of another booking is refused', async () => {
    const a = await job();
    const b = await job();
    refused(await go(w.manager, 'POST', `/api/bookings/${a.booking.id}/work-order`, order([{ jobLineId: b.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '10' }])), 422, 'UNKNOWN_REFERENCE');
  });

  it('an accountant gets 403', async () => {
    const j = await job();
    const res = await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([{ jobLineId: j.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '10' }]));
    expect(res.statusCode).toBe(403);
    // Nor can the ordinary form link a job line.
    const plain = await go(w.accountant, 'POST', '/api/work-orders', { contractorId: painter, projectId: j.booking.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Paint', woDate: today, retentionBps: 500, items: [{ rateItemId: item('Emulsion two coats'), qty: '10', jobLineId: j.lines[0]!.id }] });
    expect(plain.statusCode).toBe(403);
  });
});

describe('the trade of material issued for the order (3.7 with 4.2)', () => {
  it("an order of the job's painting line pre-picks Painting on an issue", async () => {
    const j = await job();
    const wo = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([{ jobLineId: j.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '1000' }])), 201);
    const picked = ok(await go(w.manager, 'GET', `/api/stock/issue-trades?projectId=${j.booking.projectId}&workOrderId=${wo.id}`));
    expect(picked.suggested).toBe('painting');
    const both = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([
      { jobLineId: j.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '10' },
      { jobLineId: j.lines[1]!.id, rateItemId: item('Tile laying'), qty: '1', overCostReason: 'Tiler is short this month' },
    ])), 201);
    expect(ok(await go(w.manager, 'GET', `/api/stock/issue-trades?projectId=${j.booking.projectId}&workOrderId=${both.id}`)).suggested).toBeNull();
  });
});

describe("the client's measurement copied into his book (4.2)", () => {
  it('a verified client sheet is copied once into a draft of his book', async () => {
    const j = await job();
    const wo = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([{ jobLineId: j.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '1000' }])), 201);
    await issue(wo.id);
    const sheet = await verifiedSheet(j.booking.id, [
      { jobLineId: j.lines[0]!.id, place: 'Hall', length: '30', height: '10' },
      { jobLineId: j.lines[0]!.id, place: 'Hall door', length: '3', height: '7', deduction: true },
    ]);
    const offered = ok(await go(w.manager, 'GET', `/api/work-orders/${wo.id}/job-measurements`));
    expect(offered.map((m: { id: string }) => m.id)).toEqual([sheet.id]);
    const copy = ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/copy-job-measurement`, { jobMeasurementId: sheet.id }), 201);
    expect(copy.measurement).toMatchObject({ status: 'draft', workOrderId: wo.id, jobMeasurementId: sheet.id });
    expect(copy.measurement.lines.map((l: { location: string; length: string; height: string; qty: string; deduction: boolean }) => [l.location, l.length, l.height, l.qty, l.deduction])).toEqual([
      ['Hall', '30.000', '10.000', '300.000', false],
      ['Hall door', '3.000', '7.000', '-21.000', true],
    ]);
    expect(copy.leftOut).toEqual([]);
    refused(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/copy-job-measurement`, { jobMeasurementId: sheet.id }), 409, 'JOB_MEASUREMENT_COPIED');
    expect(ok(await go(w.manager, 'GET', `/api/work-orders/${wo.id}/job-measurements`))).toEqual([]);
    // The job sheet's photos meet his book's photo rule: it submits with no new photo.
    ok(await go(w.manager, 'POST', `/api/measurements/${copy.measurement.id}/submit`, {}));
  });

  it("review M-7: the client's sheet is not cancelled while a live copy in his book comes from it", async () => {
    const j = await job();
    const wo = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([{ jobLineId: j.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '1000' }])), 201);
    await issue(wo.id);
    const sheet = await verifiedSheet(j.booking.id, [{ jobLineId: j.lines[0]!.id, place: 'Hall', length: '30', height: '10' }]);
    const copy = ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/copy-job-measurement`, { jobMeasurementId: sheet.id }), 201);
    const res = refused(await go(w.owner, 'POST', `/api/job-measurements/${sheet.id}/cancel`, { comment: 'Measured twice' }), 409, 'JOB_MEASUREMENT_COPIED_LIVE');
    expect(res.message).toBe("The contractor's measurement book was copied from this sheet. Cancel that copy first, then cancel this measurement.");
    // Once his copy is discarded, the sheet can be cancelled.
    ok(await go(w.manager, 'POST', `/api/measurements/${copy.measurement.id}/discard`, { comment: 'Copied by mistake' }));
    expect(ok(await go(w.owner, 'POST', `/api/job-measurements/${sheet.id}/cancel`, { comment: 'Measured twice' })).status).toBe('cancelled');
  });

  it('rows of lines not on this order are left out and named', async () => {
    const j = await job();
    const wo = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([{ jobLineId: j.lines[0]!.id, rateItemId: item('Emulsion two coats'), qty: '1000' }])), 201);
    await issue(wo.id);
    const sheet = await verifiedSheet(j.booking.id, [
      { jobLineId: j.lines[0]!.id, place: 'Bedroom', length: '12', height: '10' },
      { jobLineId: j.lines[1]!.id, place: 'Bedroom', length: '12', breadth: '10' },
    ]);
    const copy = ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/copy-job-measurement`, { jobMeasurementId: sheet.id }), 201);
    expect(copy.measurement.lines).toHaveLength(1);
    expect(copy.leftOut).toEqual([{ lineNo: 2, description: 'Floor tiles, laying only', rows: 1 }]);
  });

  it('nothing to copy is refused, and the supervisor cannot copy', async () => {
    const j = await job();
    const wo = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, order([{ jobLineId: j.lines[2]!.id, rateItemId: item('Skirting by count'), qty: '40' }])), 201);
    await issue(wo.id);
    const sheet = await verifiedSheet(j.booking.id, [{ jobLineId: j.lines[2]!.id, place: 'Hall', length: '40' }]);
    expect((await go(w.supervisor, 'POST', `/api/work-orders/${wo.id}/copy-job-measurement`, { jobMeasurementId: sheet.id })).statusCode).toBe(403);
    // The skirting is in rft on the job and by count on his order: not the same kind of unit.
    refused(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/copy-job-measurement`, { jobMeasurementId: sheet.id }), 422, 'NOTHING_TO_COPY');
  });
});
