import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb } from './helpers.js';

async function dbExists(name: string): Promise<boolean> {
  const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await c.connect();
  try {
    const r = await c.query(`select 1 from pg_database where datname = $1`, [name]);
    return r.rowCount === 1;
  } finally {
    await c.end();
  }
}

const uniqueName = (tag: string) => `aghora_test_${tag}_${process.pid}_${Date.now()}`;

describe('createTestDb', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function tmp(): string {
    const d = mkdtempSync(join(tmpdir(), 'aghora-mig-'));
    dirs.push(d);
    return d;
  }

  it('fails loudly and drops the database when .sql files exist without a journal', async () => {
    const dir = tmp();
    writeFileSync(join(dir, '0000_init.sql'), 'create table x (id int);');
    const name = uniqueName('nojournal');
    await expect(createTestDb({ migrationsFolder: dir, name })).rejects.toThrow(/_journal\.json/);
    expect(await dbExists(name)).toBe(false);
  });

  it('drops the database when a migration fails', async () => {
    const dir = tmp();
    mkdirSync(join(dir, 'meta'));
    writeFileSync(
      join(dir, 'meta', '_journal.json'),
      JSON.stringify({
        version: '7',
        dialect: 'postgresql',
        entries: [{ idx: 0, version: '7', when: 1, tag: '0000_bad', breakpoints: true }],
      }),
    );
    writeFileSync(join(dir, '0000_bad.sql'), 'this is not sql;');
    const name = uniqueName('badsql');
    await expect(createTestDb({ migrationsFolder: dir, name })).rejects.toThrow();
    expect(await dbExists(name)).toBe(false);
  });

  it('tolerates an empty migrations folder', async () => {
    const t = await createTestDb({ migrationsFolder: tmp() });
    await t.drop();
  });
});
