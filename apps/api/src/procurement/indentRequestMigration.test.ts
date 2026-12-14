import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';

it('adds request identity without rewriting legacy indent fields or item lines', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'aghora-indent-request-migration-'));
  let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 35);
    writeFileSync(path, JSON.stringify(journal));
    const fixture = await createTestDb({ migrationsFolder: folder }); drop = fixture.drop;
    const db = fixture.db;
    const actor = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional legacy indent operator','9800010061','unusable-fixture','supervisor') returning id`)).rows[0]!.id;
    const other = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional second indent operator','9800010062','unusable-fixture','manager') returning id`)).rows[0]!.id;
    const project = (await db.execute<{ id: string }>(sql`insert into projects(code,name,type,site_address,state_code) values('IND-LEGACY','Fictional legacy site','turnkey','Fictional site','23') returning id`)).rows[0]!.id;
    const item = (await db.execute<{ id: string }>(sql`insert into items(code,name,category,uom,gst_bps) values('IND-LEGACY','Fictional legacy cement','material','bag',1800) returning id`)).rows[0]!.id;
    const id = (await db.execute<{ id: string }>(sql`insert into indents(project_id,required_by,note,created_by,updated_at) values(${project},'2026-12-20','Fictional original wanted material',${actor},'2026-12-13T01:00:00.000Z') returning id`)).rows[0]!.id;
    await db.execute(sql`insert into indent_lines(indent_id,line_no,item_id,qty,note) values(${id},1,${item},'12.125','Fictional original item instruction')`);
    const before = (await db.execute(sql`select to_jsonb(i) as row from indents i where id=${id}`)).rows[0]!.row;
    const lines = (await db.execute(sql`select to_jsonb(l) as row from indent_lines l where indent_id=${id}`)).rows;
    await runMigrations(db);
    const after = (await db.execute<{ row: Record<string, unknown> }>(sql`select to_jsonb(i) as row from indents i where id=${id}`)).rows[0]!.row;
    const { request_id, request_fingerprint, ...legacy } = after;
    expect(legacy).toEqual(before);
    expect(request_id).toBeNull(); expect(request_fingerprint).toBeNull();
    expect((await db.execute(sql`select to_jsonb(l) as row from indent_lines l where indent_id=${id}`)).rows).toEqual(lines);
    await runMigrations(db);
    const key = randomUUID(), digest = 'a'.repeat(64);
    const insert = (requestId: string | null, fingerprint: string | null, creator = actor) => db.execute(sql`insert into indents(project_id,required_by,created_by,request_id,request_fingerprint) values(${project},'2026-12-20',${creator},${requestId},${fingerprint})`);
    await insert(key, digest);
    await insert(key, digest, other);
    await expect(insert(key, digest)).rejects.toMatchObject({ cause: { code: '23505', constraint: 'indents_request_unique' } });
    await expect(insert(randomUUID(), null)).rejects.toMatchObject({ cause: { code: '23514', constraint: 'indents_request_check' } });
    await expect(insert(null, digest)).rejects.toMatchObject({ cause: { code: '23514', constraint: 'indents_request_check' } });
    await expect(insert(randomUUID(), 'invalid')).rejects.toMatchObject({ cause: { code: '23514', constraint: 'indents_request_check' } });
  } finally { await drop?.(); rmSync(folder, { recursive: true, force: true }); }
});
