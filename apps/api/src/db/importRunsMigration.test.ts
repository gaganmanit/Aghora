import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string; constraint?: string } };
    return `${err.cause?.constraint ?? ''} ${err.cause?.message ?? err.message}`;
  }
  return 'not refused';
}

/** Pass 11, 1.6: 0115 makes import_runs, runs twice without harm, and keeps its rules. */
it('0115 runs twice and keeps the import rules', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0115_import_runs.sql'), 'utf8');
    for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional importer','9800010115','unusable-fixture','accountant') returning id`)).rows[0]!.id;
    const fp = 'a'.repeat(64);
    const run = (requestId: string, kind = 'items', fingerprint = fp, total = 3, added = 2, skipped = 1) =>
      db.execute(sql`insert into import_runs(kind,request_id,request_fingerprint,rows_total,rows_added,rows_skipped,result,created_by) values(${kind},${requestId},${fingerprint},${total},${added},${skipped},'{}'::jsonb,${user})`);
    const id = '00000000-0000-4000-8000-000000000115';
    await run(id);
    expect(await refusal(run(id))).toMatch(/import_runs_request_unique/);
    expect(await refusal(run('00000000-0000-4000-8000-000000000116', 'vouchers'))).toMatch(/import_runs_kind_check/);
    expect(await refusal(run('00000000-0000-4000-8000-000000000117', 'items', 'not-hex'))).toMatch(/import_runs_fingerprint_check/);
    expect(await refusal(run('00000000-0000-4000-8000-000000000118', 'items', fp, 2, 2, 1))).toMatch(/import_runs_counts_check/);
  } finally {
    await drop();
  }
});
