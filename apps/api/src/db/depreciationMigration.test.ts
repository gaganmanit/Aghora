import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, or, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accounts } from './schema/accounting.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 10, 1.7: 0096 adds 5970 Depreciation once and the depreciation_runs table, and runs twice. */
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0096_depreciation.sql'), 'utf8');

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

describe('migration 0096', () => {
  it('one 5970 under 5000, however often it runs', async () => {
    // A migrated database before the seed: the expense group as production has it.
    await fixture.db.execute(sql.raw(`insert into accounts(code, system_key, name, kind, is_group) values ('5000', '5000', 'Expenses', 'expense', true)`));
    await runMigration();
    await runMigration();
    const rows = await fixture.db
      .select({ id: accounts.id, name: accounts.name, kind: accounts.kind, isGroup: accounts.isGroup, requiresProject: accounts.requiresProject, parentId: accounts.parentId })
      .from(accounts)
      .where(or(eq(accounts.code, '5970'), eq(accounts.systemKey, '5970')));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Depreciation', kind: 'expense', isGroup: false, requiresProject: false });
    const [parent] = await fixture.db.select({ code: accounts.code }).from(accounts).where(eq(accounts.id, rows[0]!.parentId!));
    expect(parent?.code).toBe('5000');
    const t = await fixture.db.execute(sql`select to_regclass('public.depreciation_runs') as t`);
    expect((t.rows[0] as { t: string | null }).t).toBe('depreciation_runs');
  });
});
