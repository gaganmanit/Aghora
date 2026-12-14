import { afterAll, beforeAll, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb } from './helpers.js';
import { backendPid, blockedCount, waitForBlocked } from './locks.js';
import type { Db } from '../db/client.js';

let t: { db: Db; drop(): Promise<void> };
beforeAll(async () => {
  t = await createTestDb({ migrationsFolder: '/nonexistent' });
  await t.db.execute(sql`create table probe (id int primary key, v text)`);
  await t.db.execute(sql`insert into probe values (1, 'a')`);
});
afterAll(async () => { await t?.drop(); });

it('sees a request blocked by the held row lock, whatever SQL it runs', async () => {
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((r) => { entered = r; }), hold = new Promise<void>((r) => { release = r; });
  let holder = 0;
  const holding = t.db.transaction(async (tx) => {
    holder = await backendPid(tx);
    await tx.execute(sql`select * from probe where id = 1 for update`);
    entered(); await hold;
  });
  await ready;
  expect(await blockedCount(t.db, holder)).toBe(0);
  // Drizzle queries are lazy: start this one now.
  const waiting = Promise.resolve(t.db.execute(sql`update probe set v = 'b' where id = 1`));
  try {
    await waitForBlocked(t.db, { by: holder, what: 'the update' });
    expect(await blockedCount(t.db)).toBe(1);
    await expect(waitForBlocked(t.db, { by: holder + 100000, timeoutMs: 100, what: 'nothing' })).rejects.toThrow(/nothing did not wait/);
  } finally { release(); await holding; }
  await waiting;
  expect(await blockedCount(t.db)).toBe(0);
});

it('no concurrency test waits on the SQL text of another query', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const root = new URL('..', import.meta.url).pathname;
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.test.ts') ? [join(dir, e.name)] : []);
  const textual = walk(root).filter((f) => /\bquery\s+i?like\b/.test(readFileSync(f, 'utf8')));
  expect(textual.map((f) => f.slice(root.length))).toEqual([]);
});
