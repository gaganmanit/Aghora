import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 1.4: 0136 adds the client's measurement book and its rows, and runs twice. */
it('0136 runs twice with its checks in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0136_job_measurements.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const names = (await db.execute<{ conname: string }>(sql`select conname from pg_constraint where conrelid in ('job_measurements'::regclass, 'job_measurement_rows'::regclass) order by conname`)).rows.map((r) => r.conname);
    expect(names).toEqual(expect.arrayContaining([
      'job_measurements_status_check', 'job_measurements_numbered_check', 'job_measurements_signed_check', 'job_measurements_request_check',
      'job_measurements_doc_no_unique', 'job_measurement_rows_row_unique', 'job_measurement_rows_sign_check', 'job_measurement_rows_job_line_id_job_lines_id_fk',
    ]));
    const idx = (await db.execute<{ indexname: string }>(sql`select indexname from pg_indexes where tablename in ('job_measurements','job_measurement_rows') order by indexname`)).rows.map((r) => r.indexname);
    expect(idx).toEqual(expect.arrayContaining(['job_measurements_request_unique', 'job_measurements_booking_idx', 'job_measurement_rows_line_idx']));
  } finally {
    await drop();
  }
});
