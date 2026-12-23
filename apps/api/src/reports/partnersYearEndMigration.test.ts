import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';

/** A database migrated up to 0059, with the partners' funds group as production has it. */
async function before0060(run: (db: Awaited<ReturnType<typeof createTestDb>>) => Promise<void>) {
  const folder = mkdtempSync(join(tmpdir(), 'aghora-0060-'));
  cpSync(MIGRATIONS_DIR, folder, { recursive: true });
  const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
  journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0060');
  writeFileSync(path, JSON.stringify(journal));
  const t = await createTestDb({ migrationsFolder: folder });
  try {
    await t.db.execute(sql.raw(`insert into accounts(code, system_key, name, kind, is_group) values ('3000', '3000', 'Partners'' Funds', 'equity', true)`));
    await run(t);
  } finally {
    await t.drop();
    rmSync(folder, { recursive: true, force: true });
  }
}

const apply = async (t: Awaited<ReturnType<typeof createTestDb>>) => {
  const migration = readFileSync(join(MIGRATIONS_DIR, '0060_partners_year_end.sql'), 'utf8');
  for (let pass = 0; pass < 2; pass++) for (const statement of migration.split('--> statement-breakpoint')) await t.db.execute(sql.raw(statement));
};

describe('migration 0060', () => {
  it('adds 3300 under the partners funds once', async () => {
    await before0060(async (t) => {
      await apply(t);
      const rows = (await t.db.execute(sql.raw(`select a.code, a.system_key, a.kind, a.is_group, p.code as parent from accounts a join accounts p on p.id = a.parent_id where a.system_key = '3300'`))).rows;
      expect(rows).toEqual([{ code: '3300', system_key: '3300', kind: 'equity', is_group: false, parent: '3000' }]);
      expect((await t.db.execute(sql.raw(`select count(*)::int as n from partner_year_ends`))).rows).toEqual([{ n: 0 }]);
    });
  });

  it('leaves a ledger already on code 3300 alone', async () => {
    await before0060(async (t) => {
      await t.db.execute(sql.raw(`insert into accounts(code, name, kind) values ('3300', 'Fictional Reserve', 'equity')`));
      await apply(t);
      const rows = (await t.db.execute(sql.raw(`select code, system_key, name from accounts where code = '3300' or system_key = '3300'`))).rows;
      expect(rows).toEqual([{ code: '3300', system_key: null, name: 'Fictional Reserve' }]);
    });
  });
});
