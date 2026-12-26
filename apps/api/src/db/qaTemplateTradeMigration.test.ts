import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 3.10: 0150 gives checklists a trade and tags the installed starters, and runs twice. */
it('0150 tags BRICK, keeps a trade already set, leaves FINISH null, and runs twice', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0150_qa_template_trade.sql'), 'utf8');
    const run = async () => {
      for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    };
    await db.execute(sql.raw(`insert into qa_templates (code, name, stage) values ('EXC','Excavation','excavation'),('BRICK','Brickwork','brickwork'),('PLASTER','Plaster','plaster'),('FINISH','Final finishing','finishing') on conflict (code) do nothing`));
    await db.execute(sql.raw(`update qa_templates set trade = null`));
    // An office edit that gave PLASTER another trade is kept.
    await db.execute(sql.raw(`update qa_templates set trade = 'putty_pop' where code = 'PLASTER'`));
    await run();
    await run();
    const rows = (await db.execute<{ code: string; trade: string | null }>(sql.raw(`select code, trade from qa_templates where code in ('BRICK','PLASTER','FINISH','EXC') order by code`))).rows;
    expect(rows).toEqual([
      { code: 'BRICK', trade: 'brickwork' },
      { code: 'EXC', trade: 'earthwork' },
      { code: 'FINISH', trade: null },
      { code: 'PLASTER', trade: 'putty_pop' },
    ]);
    const bad = await db.execute(sql.raw(`update qa_templates set trade = 'masonry' where code = 'BRICK'`)).then(() => null, (e: Error) => e);
    expect(bad).not.toBeNull();
  } finally {
    await drop();
  }
});
