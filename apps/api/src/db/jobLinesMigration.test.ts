import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { jobLines } from './schema/sales.js';
import { call, COMPANY_GSTIN, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { setSetting } from '../masters/settings.js';
import { bookedTurnkey, bookedWorks } from '../works/jobFixture.js';

/**
 * Pass 12, 1.1: 0134 makes the job lines table and copies the quoted lines of each works booking
 * that is not cancelled and has none. Fictional names.
 */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0134_job_lines.sql'), 'utf8');
let w: VoucherWorld;

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

it('0134 runs twice: a works booking gets its two lines, a cancelled one and a turnkey one none', async () => {
  const two = [
    { trade: 'painting', description: 'Plastic emulsion, 2 coats', unit: 'sqft', qty: '1450', ratePaise: 2_800 },
    { trade: 'flooring_tiling', description: 'Vitrified tiles, laying only', unit: 'sqft', qty: '600', ratePaise: 4_500 },
  ];
  const works = await bookedWorks(w, 'Mrs A. Sharma (fictional)', '9826013401', two);
  const cancelled = await bookedWorks(w, 'Mr G. Mehta (fictional)', '9826013402', two);
  const res = await call(w.app, w.owner, 'POST', `/api/bookings/${cancelled.booking.id}/cancel`, { reason: 'Client changed plans' });
  expect(res.statusCode, res.body).toBe(200);
  const turnkey = await bookedTurnkey(w, 'Ms H. Iyer (fictional)', '9826013403');
  // As production before 0134: no job lines at all.
  await w.db.delete(jobLines);
  for (let i = 0; i < 2; i++) {
    await w.db.transaction(async (tx) => {
      for (const s of MIGRATION.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
    });
  }
  const of = (bookingId: string) => w.db.select().from(jobLines).where(eq(jobLines.bookingId, bookingId)).orderBy(asc(jobLines.lineNo));
  const copied = await of(works.booking.id);
  expect(copied.map((l) => [l.lineNo, l.source, l.trade, l.qty, l.ratePaise])).toEqual([
    [1, 'quoted', 'painting', '1450.000', 2_800],
    [2, 'quoted', 'flooring_tiling', '600.000', 4_500],
  ]);
  expect(await of(cancelled.booking.id)).toEqual([]);
  expect(await of(turnkey.booking.id)).toEqual([]);
  const checks = (await w.db.execute<{ conname: string }>(sql`select conname from pg_constraint where conname like 'job_lines_%' order by conname`)).rows.map((r) => r.conname);
  expect(checks).toEqual(expect.arrayContaining(['job_lines_line_unique', 'job_lines_link_check', 'job_lines_source_check', 'job_lines_trade_check', 'job_lines_unit_check', 'job_lines_values_check']));
});
