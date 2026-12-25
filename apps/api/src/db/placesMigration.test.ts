import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 11, 4.4: 0129 adds the places of a site and the place on snags and inspections, and runs twice. */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0129_project_places.sql'), 'utf8');
let t: Awaited<ReturnType<typeof createTestDb>>;

beforeAll(async () => {
  t = await createTestDb();
}, 90_000);
afterAll(async () => {
  await t?.drop();
});

describe('migration 0129', () => {
  it('runs twice', async () => {
    for (let i = 0; i < 2; i++) {
      await t.db.transaction(async (tx) => {
        for (const s of MIGRATION.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
      });
    }
    const cols = await t.db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.columns where column_name = 'place_id' and table_name in ('snags', 'qa_inspections') order by table_name`,
    );
    expect(cols.rows.map((r) => r.table_name)).toEqual(['qa_inspections', 'snags']);
    const idx = await t.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_indexes where indexname = 'project_places_name_unique'`);
    expect(idx.rows[0]!.n).toBe(1);
  });
});
