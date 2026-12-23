import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';

it('adds creation identity without rewriting legacy document metadata or version history', async () => {
  const folder = mkdtempSync(join(process.cwd(), 'dms-create-migration-fixture-'));
  let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 34);
    writeFileSync(path, JSON.stringify(journal));
    const ctx = await createTestDb({ migrationsFolder: folder }); drop = ctx.drop;
    const db = ctx.db;
    const actor = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional legacy operator','9800010057','unusable-fixture','accountant') returning id`)).rows[0]!.id;
    const id = (await db.execute<{ id: string }>(sql`insert into dms_documents(title,category,description,expiry_date,created_by) values('Fictional legacy licence','company','Original metadata','2027-03-31',${actor}) returning id`)).rows[0]!.id;
    await db.execute(sql`insert into dms_versions(document_id,version,filename,mime,size,storage_key,uploaded_by) values(${id},1,'legacy.pdf','application/pdf',12,'fictional/legacy',${actor})`);
    const before = (await db.execute(sql`select to_jsonb(d) as doc from dms_documents d where id=${id}`)).rows[0]!.doc;
    const versions = (await db.execute(sql`select to_jsonb(v) as row from dms_versions v where document_id=${id}`)).rows;
    await runMigrations(db);
    const after = (await db.execute<{ doc: Record<string, unknown> }>(sql`select to_jsonb(d) as doc from dms_documents d where id=${id}`)).rows[0]!.doc;
    // Pass 8 (0073) adds send_to_site, false for every existing document.
    const { request_id, request_fingerprint, send_to_site, ...legacy } = after;
    expect(legacy).toEqual(before);
    expect(send_to_site).toBe(false);
    expect(request_id).toBeNull(); expect(request_fingerprint).toBeNull();
    expect((await db.execute(sql`select to_jsonb(v) as row from dms_versions v where document_id=${id}`)).rows).toEqual(versions);
    await runMigrations(db);
    const key = randomUUID(), fingerprint = 'a'.repeat(64);
    const insert = (requestId: string | null, digest: string | null) => db.execute(sql`insert into dms_documents(title,category,created_by,request_id,request_fingerprint) values('Fictional keyed document','company',${actor},${requestId},${digest})`);
    await insert(key, fingerprint);
    await expect(insert(key, fingerprint)).rejects.toMatchObject({ cause: { code: '23505', constraint: 'dms_documents_request_unique' } });
    await expect(insert(randomUUID(), null)).rejects.toMatchObject({ cause: { code: '23514', constraint: 'dms_documents_request_check' } });
    await expect(insert(null, fingerprint)).rejects.toMatchObject({ cause: { code: '23514', constraint: 'dms_documents_request_check' } });
    await expect(insert(randomUUID(), 'invalid')).rejects.toMatchObject({ cause: { code: '23514', constraint: 'dms_documents_request_check' } });
  } finally { await drop?.(); rmSync(folder, { recursive: true, force: true }); }
});
