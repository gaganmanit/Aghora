import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';

it('adds nullable upload request metadata without rewriting existing legacy attachments', async () => {
  const folder = mkdtempSync(join(process.cwd(), 'upload-migration-fixture-')); let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true }); const journalFile = join(folder, 'meta/_journal.json'); const journal = JSON.parse(readFileSync(journalFile, 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 32); writeFileSync(journalFile, JSON.stringify(journal));
    const ctx = await createTestDb({ migrationsFolder: folder }); drop = ctx.drop; const db = ctx.db;
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional legacy uploader','9800010065','unusable-fixture','supervisor') returning id`)).rows[0]!.id;
    const legacy = (await db.execute<{ id: string }>(sql`insert into attachments(doc_type,doc_id,filename,mime,size,storage_key,uploaded_by) values('dpr',gen_random_uuid(),'legacy.jpg','image/jpeg',12,'fictional/legacy',${user}) returning id`)).rows[0]!.id;
    const before = (await db.execute(sql`select to_jsonb(a) as row from attachments a where id=${legacy}`)).rows[0]!.row;
    await runMigrations(db); const after = (await db.execute<{ row: Record<string, unknown> }>(sql`select to_jsonb(a) as row from attachments a where id=${legacy}`)).rows[0]!.row;
    const { request_id, request_sha256, ...original } = after; expect(original).toEqual(before); expect(request_id).toBeNull(); expect(request_sha256).toBeNull();
    await runMigrations(db); expect((await db.execute(sql`select count(*)::int as n from attachments`)).rows[0]!.n).toBe(1);
  } finally { await drop?.(); rmSync(folder, { recursive: true, force: true }); }
});
