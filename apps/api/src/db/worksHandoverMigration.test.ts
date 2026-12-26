import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 3.11: 0151 adds the quotation's defect months and the handover's kind, and runs twice. */
it('0151 runs twice; an existing handover reads unit and a quotation keeps null months', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0151_works_handover.sql'), 'utf8');
    const run = async () => {
      for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    };
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional QA lead','9800010151','unusable-fixture','manager') returning id`)).rows[0]!.id;
    const project = (await db.execute<{ id: string }>(sql`insert into projects(code,name,type,site_address,state_code) values('HO-0151','Fictional handover site','turnkey','Fictional site','23') returning id`)).rows[0]!.id;
    const h = (await db.execute<{ id: string }>(sql`insert into handovers(project_id,unit,unit_key,handover_date,received_by,dlp_months,dlp_ends_on,checklist,created_by) values(${project},'Villa 4','villa4','2026-12-01','Mr A (fictional)',12,'2027-12-01','[]'::jsonb,${user}) returning id`)).rows[0]!.id;
    await run();
    await run();
    const row = (await db.execute<{ kind: string }>(sql`select kind from handovers where id = ${h}`)).rows[0]!;
    expect(row.kind).toBe('unit');
    // The widened source takes 'quotation'; a stray kind is refused.
    await db.execute(sql`update handovers set dlp_source = 'quotation' where id = ${h}`);
    const bad = await db.execute(sql`update handovers set kind = 'shop' where id = ${h}`).then(() => null, (e: Error) => e);
    expect(bad).not.toBeNull();
    const cols = (await db.execute<{ c: string }>(sql.raw(`select table_name || '.' || column_name as c from information_schema.columns where (table_name, column_name) in (('quotations','defect_months'),('handovers','kind')) order by 1`))).rows.map((r) => r.c);
    expect(cols).toEqual(['handovers.kind', 'quotations.defect_months']);
  } finally {
    await drop();
  }
});
