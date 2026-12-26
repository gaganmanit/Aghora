import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/**
 * Pass 13, Group 1: migrations 0160 to 0166 (0167 is spare). Each journal `when` is
 * 1797304900000 + (n − 93) × 100000 and later than 0159's; 0166 starts every party in English.
 */
const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8')) as {
  entries: Array<{ idx: number; when: number; tag: string }>;
};

describe('Pass 13 Group 1 migrations', () => {
  it('0160 to 0166 are in the journal with the agreed times', () => {
    const group = journal.entries.filter((e) => e.tag >= '0160' && e.tag < '0167');
    expect(group.map((e) => e.tag.slice(0, 4))).toEqual(['0160', '0161', '0162', '0163', '0164', '0165', '0166']);
    for (const e of group) expect(e.when, e.tag).toBe(1797304900000 + (Number(e.tag.slice(0, 4)) - 93) * 100000);
    expect(group.map((e) => e.idx)).toEqual([148, 149, 150, 151, 152, 153, 154]);
    const whens = journal.entries.map((e) => e.when);
    for (let i = 1; i < whens.length; i++) expect(whens[i]!, journal.entries[i]!.tag).toBeGreaterThan(whens[i - 1]!);
  });

  describe('0166 party language', () => {
    let fixture: Awaited<ReturnType<typeof createTestDb>>;
    beforeAll(async () => {
      fixture = await createTestDb();
    }, 60_000);
    afterAll(async () => {
      await fixture?.drop();
    });

    it('a party starts in English and takes only English or Hindi', async () => {
      const rows = await fixture.db.execute<{ language: string }>(sql`insert into parties (type, name, daily_rate_paise) values ('labour', 'Fictional Mohan', 50000) returning language`);
      expect(rows.rows[0]!.language).toBe('en');
      await expect(fixture.db.execute(sql`insert into parties (type, name, language) values ('labour', 'Fictional Sohan', 'fr')`)).rejects.toThrow();
    });
  });
});
