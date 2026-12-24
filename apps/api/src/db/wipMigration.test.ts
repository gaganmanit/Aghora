import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, or, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accounts } from './schema/accounting.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 10, 2.5: 0104 adds 1196 and 2180 once each, per project, and the wip_worksheets table, and runs twice. */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0104_wip_worksheets.sql'), 'utf8');

let fixture: Awaited<ReturnType<typeof createTestDb>>;
async function runMigration() {
  await fixture.db.transaction(async (tx) => {
    for (const s of MIGRATION.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
  });
}

beforeAll(async () => {
  fixture = await createTestDb();
}, 60_000);
afterAll(async () => {
  await fixture?.drop();
});

describe('migration 0104', () => {
  it('one 1196 and one 2180, however often it runs', async () => {
    // A migrated database before the seed: the two groups as production has them.
    await fixture.db.execute(sql.raw(`insert into accounts(code, system_key, name, kind, is_group) values ('1100', '1100', 'Current Assets', 'asset', true), ('2100', '2100', 'Current Liabilities', 'liability', true)`));
    await runMigration();
    await runMigration();
    for (const [code, name, kind, parentCode] of [
      ['1196', 'Unbilled work (work in progress)', 'asset', '1100'],
      ['2180', 'Billed ahead of work', 'liability', '2100'],
    ] as const) {
      const rows = await fixture.db
        .select({ name: accounts.name, kind: accounts.kind, isGroup: accounts.isGroup, requiresProject: accounts.requiresProject, parentId: accounts.parentId })
        .from(accounts)
        .where(or(eq(accounts.code, code), eq(accounts.systemKey, code)));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ name, kind, isGroup: false, requiresProject: true });
      const [parent] = await fixture.db.select({ code: accounts.code }).from(accounts).where(eq(accounts.id, rows[0]!.parentId!));
      expect(parent?.code).toBe(parentCode);
    }
    const t = await fixture.db.execute(sql`select to_regclass('public.wip_worksheets') as t`);
    expect((t.rows[0] as { t: string | null }).t).toBe('wip_worksheets');
  });
});
