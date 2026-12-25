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

/** Submits, verifies and approves a draft sales invoice (accountant, manager, owner): it posts through postEntry. */
export async function postInvoice(w: VoucherWorld, invoiceId: string, maker: Signed = w.accountant) {
  ok(await call(w.app, maker, 'POST', `/api/sales-invoices/${invoiceId}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/sales-invoices/${invoiceId}/verify`, {}));
  return ok(await call(w.app, w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}));
}

export const daysAgo = (n: number) => new Date(Date.parse(`${todayIst()}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** A posted opening that starts on `asOf`: nothing else may post before it (Pass 11 review C-1). Written directly, with no rows. */
export async function postedOpening(w: VoucherWorld, asOf: string) {
  const { fyOf } = await import('@aghora/shared');
  const { journalEntries, journalLines, openingBalances } = await import('../db/schema/accounting.js');
  const je = await w.db.transaction(async (tx) => {
    const [row] = await tx.insert(journalEntries).values({ entryNo: `OB/${fyOf(asOf)}/09999`, fy: fyOf(asOf), date: asOf, narration: 'Opening balances (test)', sourceType: 'opening_balance', createdBy: w.owner.id }).returning({ id: journalEntries.id });
    await tx.insert(journalLines).values([
      { entryId: row!.id, accountId: w.A['1110']!, debitPaise: 100 },
      { entryId: row!.id, accountId: w.A['2110']!, creditPaise: 100 },
    ]);
    return row;
  });
  await w.db.insert(openingBalances).values({ docNo: `OB/${fyOf(asOf)}/09999`, asOf, status: 'posted', journalEntryId: je!.id, createdBy: w.owner.id, postedAt: new Date() });
}
