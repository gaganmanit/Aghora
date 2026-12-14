import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';

it('adds request identity to a register with existing legacy deliveries without rewriting them', async () => {
  const folder = mkdtempSync(join(process.cwd(), 'grn-migration-fixture-'));
  let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const journalFile = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 30);
    writeFileSync(journalFile, JSON.stringify(journal));
    const ctx = await createTestDb({ migrationsFolder: folder });
    drop = ctx.drop;
    const db = ctx.db;
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional legacy maker','9800010055','unusable-fixture','supervisor') returning id`)).rows[0]!.id;
    const site = (await db.execute<{ id: string }>(sql`insert into projects(code,name,type,site_address,state_code) values('LEG-GRN','Fictional legacy site','turnkey','Fictional site','23') returning id`)).rows[0]!.id;
    const vendor = (await db.execute<{ id: string }>(sql`insert into parties(type,name) values('vendor','Fictional legacy supplier') returning id`)).rows[0]!.id;
    const po = (await db.execute<{ id: string }>(sql`insert into purchase_orders(vendor_id,project_id,po_date,place_of_supply,inter_state,taxable_paise,cgst_paise,sgst_paise,igst_paise,round_off_paise,total_paise,created_by) values(${vendor},${site},'2026-12-01','23',false,0,0,0,0,0,0,${user}) returning id`)).rows[0]!.id;
    const legacy = (await db.execute<{ id: string }>(sql`insert into grns(purchase_order_id,project_id,vendor_id,grn_date,notes,created_by) values(${po},${site},${vendor},'2026-12-01','Original legacy note',${user}) returning id`)).rows[0]!.id;
    const before = (await db.execute(sql`select to_jsonb(g) as row from grns g where id=${legacy}`)).rows[0]!.row;
    await runMigrations(db);
    const after = (await db.execute<{ row: Record<string, unknown> }>(sql`select to_jsonb(g) as row from grns g where id=${legacy}`)).rows[0]!.row;
    const { request_id, request_fingerprint, ...previous } = after;
    expect(previous).toEqual(before);
    expect(request_id).toBeNull();
    expect(request_fingerprint).toBeNull();
    await runMigrations(db);
    expect((await db.execute(sql`select count(*)::int as n from grns`)).rows[0]!.n).toBe(1);
  } finally {
    await drop?.();
    rmSync(folder, { recursive: true, force: true });
  }
});
