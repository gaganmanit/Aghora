import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { call, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { bookedWorks, onSite, photo } from './jobFixture.js';

/** Pass 12, Group 2: helpers for the running bill, stage and final account tests. Fictional names and rates. */

type Res = { statusCode: number; body: string; json(): any };
export const ok = (res: Res, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
export const refused = (res: Res, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
  return res.json();
};

/** Interior paint 1,000 sq ft at ₹12, and floor tiles 600 sq ft at ₹45. */
export const PAINT_TILES = [
  { trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000', ratePaise: 1_200 },
  { trade: 'flooring_tiling', description: 'Floor tiles, laying only', unit: 'sqft', qty: '600', ratePaise: 4_500 },
];

/** Only interior paint, 1,000 sq ft at ₹12 (agreement ₹12,000). */
export const PAINT_ONLY = [PAINT_TILES[0]!];

let phone = 9826020000;

/** A converted works booking with the supervisor on its site, and its job lines. */
export async function worksJob(w: VoucherWorld, lines: unknown[] = PAINT_TILES) {
  ++phone;
  const { booking, quotation } = await bookedWorks(w, `Mrs A. Sharma ${phone} (fictional)`, String(phone), lines);
  await onSite(w, w.supervisor.id, booking.projectId);
  const jobLines = ok(await call(w.app, w.manager, 'GET', `/api/bookings/${booking.id}/job-lines`)) as Array<{ id: string; lineNo: number }>;
  return { booking, quotation, lines: jobLines };
}

/** A wall row: length × 10 ft height. */
export const wall = (jobLineId: string, length: string, place = 'Hall') => ({ jobLineId, place, length, height: '10' });

/** Records a sheet as the supervisor, adds a photo, submits, and has the manager verify it. */
export async function verifiedSheet(w: VoucherWorld, bookingId: string, rows: unknown[], measuredOn = todayIst(), comment?: string) {
  const m = ok(await call(w.app, w.supervisor, 'POST', '/api/job-measurements', { bookingId, measuredOn, rows, requestId: randomUUID() }), 201);
  await photo(w, w.supervisor, 'job_measurement', m.id);
  ok(await call(w.app, w.supervisor, 'POST', `/api/job-measurements/${m.id}/submit`, {}));
  return ok(await call(w.app, w.manager, 'POST', `/api/job-measurements/${m.id}/approve`, comment ? { comment } : {}));
}

/** One labourer present on the project on `date`. */
export async function attended(w: VoucherWorld, projectId: string, date = todayIst()) {
  const [p] = await w.db.insert(parties).values({ type: 'labour', name: `Labourer ${++phone} (fictional)` }).returning({ id: parties.id });
  await w.db.insert(attendance).values({ projectId, partyId: p!.id, date, status: 'P', markedBy: w.supervisor.id });
}

/** Submits and approves a draft sales invoice (accountant makes, owner approves): it posts through postEntry. */
export async function postInvoice(w: VoucherWorld, invoiceId: string, maker: Signed = w.accountant) {
  ok(await call(w.app, maker, 'POST', `/api/sales-invoices/${invoiceId}/submit`, {}));
  return ok(await call(w.app, w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}));
}

export const daysAgo = (n: number) => new Date(Date.parse(`${todayIst()}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
