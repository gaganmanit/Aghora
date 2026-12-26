import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 2.5: 0142 adds the two billing reminder rules once, however often it runs. */
it('0142 runs twice and leaves one rule per source', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0142_works_billing_reminders.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const rows = (await db.execute<{ source: string; n: number }>(sql`select source, count(*)::int as n from escalation_rules where source in ('works_measured_not_billed','works_final_account_due') group by source order by source`)).rows;
    expect(rows).toEqual([{ source: 'works_final_account_due', n: 1 }, { source: 'works_measured_not_billed', n: 1 }]);
  } finally {
    await drop();
  }
});
