import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';

it('adds nullable request identity to legacy append-only stock without rewriting prior movements', async () => {
  const folder = mkdtempSync(join(process.cwd(), 'stock-issue-migration-fixture-'));
  let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 33);
    writeFileSync(path, JSON.stringify(journal));
    const ctx = await createTestDb({ migrationsFolder: folder }); drop = ctx.drop;
    const db = ctx.db;
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional legacy operator','9800010056','unusable-fixture','supervisor') returning id`)).rows[0]!.id;
    const project = (await db.execute<{ id: string }>(sql`insert into projects(code,name,type,site_address,state_code) values('LEG-ISSUE','Fictional legacy site','turnkey','Fictional site','23') returning id`)).rows[0]!.id;
    const item = (await db.execute<{ id: string }>(sql`insert into items(code,name,category,uom,gst_bps) values('LEG-ISSUE','Fictional legacy item','material','bag',0) returning id`)).rows[0]!.id;
    const legacy = (await db.execute<{ id: string }>(sql`insert into stock_movements(project_id,item_id,date,type,qty,unit_cost_paise,value_paise,source_type,note,created_by) values(${project},${item},'2026-12-01','ISSUE',-1,0,0,'issue','Original legacy note',${user}) returning id`)).rows[0]!.id;
    const before = (await db.execute(sql`select to_jsonb(s) as row from stock_movements s where id=${legacy}`)).rows[0]!.row;
    await runMigrations(db);
    const after = (await db.execute<{ row: Record<string, unknown> }>(sql`select to_jsonb(s) as row from stock_movements s where id=${legacy}`)).rows[0]!.row;
    const { request_id, request_fingerprint, contractor_id, work_order_id, slip_id, returns_movement_id, trade, ...previous } = after;
    expect(previous).toEqual(before);
    expect(request_id).toBeNull(); expect(request_fingerprint).toBeNull();
    // 0051 (Pass 7, 4.1): an existing issue names no contractor.
    expect(contractor_id).toBeNull();
    // 0067 (Pass 8, 3.1): nor a work order.
    expect(work_order_id).toBeNull();
    // 0085 and 0086 (Pass 9, 3.1 and 3.2): nor a slip, and it returns nothing.
    expect(slip_id).toBeNull();
    expect(returns_movement_id).toBeNull();
    // 0147 (Pass 12, 3.7): nor a trade.
    expect(trade).toBeNull();
    await runMigrations(db);
    expect((await db.execute(sql`select count(*)::int as n from stock_movements`)).rows[0]!.n).toBe(1);
    const triggers = await db.execute<{ tgname: string }>(sql`select tgname from pg_trigger where tgrelid='stock_movements'::regclass and not tgisinternal`);
    expect(triggers.rows.map((r) => r.tgname)).toEqual(expect.arrayContaining(['stock_movements_append_only', 'stock_movements_no_truncate']));
    const requestId = randomUUID(), fingerprint = 'a'.repeat(64);
    const keyed = (id: string | null, digest: string | null, type = 'ISSUE') => db.execute(sql`insert into stock_movements
      (project_id,item_id,date,type,qty,unit_cost_paise,value_paise,source_type,created_by,request_id,request_fingerprint)
      values(${project},${item},'2026-12-02',${type},-1,0,0,'issue',${user},${id},${digest})`);
    await keyed(requestId, fingerprint);
    await expect(keyed(requestId, fingerprint)).rejects.toMatchObject({ cause: { code: '23505', constraint: 'stock_movements_issue_request_unique' } });
    for (const invalid of [[randomUUID(), null], [null, fingerprint], [randomUUID(), 'invalid'], [randomUUID(), fingerprint, 'GRN_IN']] as const) {
      await expect(keyed(invalid[0], invalid[1], invalid[2])).rejects.toMatchObject({ cause: { code: '23514', constraint: 'stock_movements_issue_request_check' } });
    }
  } finally { await drop?.(); rmSync(folder, { recursive: true, force: true }); }
});
