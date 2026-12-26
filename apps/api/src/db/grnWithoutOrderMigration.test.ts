import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** The database's own reason (drizzle wraps it as the cause). */
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string; constraint?: string } };
    return `${err.cause?.constraint ?? ''} ${err.cause?.message ?? err.message}`;
  }
  return 'not refused';
}

/** Pass 9, 1.5: 0077 lets a draft delivery wait for its order, and runs twice without harm. */
it('0077 keeps existing deliveries, runs twice, and refuses a posted delivery with no order', async () => {
  const folder = mkdtempSync(join(process.cwd(), 'grn-without-order-fixture-'));
  let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const journalFile = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8'));
    journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0077');
    writeFileSync(journalFile, JSON.stringify(journal));
    const ctx = await createTestDb({ migrationsFolder: folder });
    drop = ctx.drop;
    const db = ctx.db;
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional maker','9800010077','unusable-fixture','supervisor') returning id`)).rows[0]!.id;
    const site = (await db.execute<{ id: string }>(sql`insert into projects(code,name,type,site_address,state_code) values('P9-GRN','Fictional site','turnkey','Fictional site','23') returning id`)).rows[0]!.id;
    const vendor = (await db.execute<{ id: string }>(sql`insert into parties(type,name) values('vendor','Fictional sand supplier') returning id`)).rows[0]!.id;
    const po = (await db.execute<{ id: string }>(sql`insert into purchase_orders(vendor_id,project_id,po_date,place_of_supply,inter_state,taxable_paise,cgst_paise,sgst_paise,igst_paise,round_off_paise,total_paise,created_by) values(${vendor},${site},'2026-12-01','23',false,0,0,0,0,0,0,${user}) returning id`)).rows[0]!.id;
    const legacy = (await db.execute<{ id: string }>(sql`insert into grns(purchase_order_id,project_id,vendor_id,grn_date,created_by) values(${po},${site},${vendor},'2026-12-01',${user}) returning id`)).rows[0]!.id;
    const before = (await db.execute(sql`select to_jsonb(g) as row from grns g where id=${legacy}`)).rows[0]!.row;

    await runMigrations(db);
    const file = readFileSync(join(MIGRATIONS_DIR, '0077_grn_without_order.sql'), 'utf8');
    for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));

    expect((await db.execute(sql`select to_jsonb(g) as row from grns g where id=${legacy}`)).rows[0]!.row).toEqual(before);
    const waiting = (await db.execute<{ id: string }>(sql`insert into grns(project_id,vendor_id,grn_date,created_by) values(${site},${vendor},'2026-12-02',${user}) returning id`)).rows[0]!.id;
    expect(await refusal(db.execute(sql`update grns set status='posted', doc_no='GRN/26-27/09999' where id=${waiting}`))).toMatch(/grns_order_needed_check/);
    // A waiting delivery can still be discarded.
    await db.execute(sql`update grns set status='cancelled' where id=${waiting}`);
    // One live order per delivery.
    const fromGrn = sql`insert into purchase_orders(vendor_id,project_id,po_date,place_of_supply,inter_state,taxable_paise,cgst_paise,sgst_paise,igst_paise,round_off_paise,total_paise,created_by,from_grn_id) values(${vendor},${site},'2026-12-02','23',false,0,0,0,0,0,0,${user},${waiting})`;
    await db.execute(fromGrn);
    expect(await refusal(db.execute(fromGrn))).toMatch(/purchase_orders_from_grn_unique/);
  } finally {
    await drop?.();
    rmSync(folder, { recursive: true, force: true });
  }
});
