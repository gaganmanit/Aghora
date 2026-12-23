import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/**
 * Review M-9: Pass 8's migrations (0058 onward) follow the plan's "re-runnable" convention, so a
 * manual re-apply after a partial deploy does no harm. Each file is run again on a migrated database.
 */
let fixture: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  fixture = await createTestDb();
}, 60_000);
afterAll(async () => {
  await fixture?.drop();
});

const pass8 = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f >= '0058');

it.each(pass8)('%s runs a second time without error', async (file) => {
  const statements = readFileSync(join(MIGRATIONS_DIR, file), 'utf8').split('--> statement-breakpoint');
  await fixture.db.transaction(async (tx) => {
    for (const s of statements) if (s.trim()) await tx.execute(sql.raw(s));
  });
  expect(true).toBe(true);
});
