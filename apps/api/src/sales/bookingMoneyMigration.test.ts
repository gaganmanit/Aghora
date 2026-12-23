import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';

it('keeps every original receipt and voucher field through two migration runs and enforces the request key', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'aghora-receipt-migration-'));
  let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 36);
    writeFileSync(path, JSON.stringify(journal));
    const fixture = await createTestDb({ migrationsFolder: folder }); drop = fixture.drop;
    const db = fixture.db;
    const actor = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional legacy receipt operator','9800010061','unusable-fixture','accountant') returning id`)).rows[0]!.id;
    const other = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional second receipt operator','9800010062','unusable-fixture','owner') returning id`)).rows[0]!.id;
    const project = (await db.execute<{ id: string }>(sql`insert into projects(code,name,type,site_address,state_code) values('RCPT-LEGACY','Fictional legacy site','turnkey','Fictional site','23') returning id`)).rows[0]!.id;
    const customer = (await db.execute<{ id: string }>(sql`insert into parties(type,name) values('client','Fictional legacy customer') returning id`)).rows[0]!.id;
    const booking = (await db.execute<{ id: string }>(sql`insert into bookings(booking_no,kind,booking_date,project_id,client_party_id,agreement_value_paise,gst_bps,created_by)
      values('RCPT/TEST','turnkey','2026-12-10',${project},${customer},45000000,1800,${actor}) returning id`)).rows[0]!.id;
    const voucher = async (creator: string) => (await db.execute<{ id: string }>(sql`insert into vouchers(type,date,narration,created_by)
      values('receipt','2026-12-10','Fictional receipt',${creator}) returning id`)).rows[0]!.id;
    const original = await voucher(actor);
    await db.execute(sql`insert into booking_receipts(booking_id,voucher_id,kind,amount_paise,created_by)
      values(${booking},${original},'token',200000,${actor})`);
    const snapshot = async () => (await db.execute(sql`select to_jsonb(v)-'instrument_ref'-'payable_kind'-'payable_id' as voucher, to_jsonb(r)-'request_id'-'request_fingerprint'-'tds_paise'-'tds_section' as receipt
      from booking_receipts r join vouchers v on r.voucher_id=v.id where v.id=${original}`)).rows;
    const before = await snapshot();
    expect(before).toHaveLength(1);
    for (let pass = 0; pass < 2; pass++) {
      await runMigrations(db);
      expect(await snapshot()).toEqual(before);
      expect((await db.execute(sql`select request_id,request_fingerprint from booking_receipts where voucher_id=${original}`)).rows)
        .toEqual([{ request_id: null, request_fingerprint: null }]);
      // Pass 7, 2.6 adds TDS: an existing receipt has none.
      expect((await db.execute(sql`select tds_paise::int as tds, tds_section from booking_receipts where voucher_id=${original}`)).rows)
        .toEqual([{ tds: 0, tds_section: null }]);
      // Pass 8, 1.1 adds the cheque or UTR number: an existing voucher has none.
      expect((await db.execute(sql`select instrument_ref from vouchers where id=${original}`)).rows)
        .toEqual([{ instrument_ref: null }]);
      // Pass 8 review M-2 (0076) adds the bill a Pay voucher pays: an existing voucher has none.
      expect((await db.execute(sql`select payable_kind, payable_id from vouchers where id=${original}`)).rows)
        .toEqual([{ payable_kind: null, payable_id: null }]);
    }
    const key = randomUUID(), digest = 'a'.repeat(64);
    const insert = async (requestId: string | null, fingerprint: string | null, creator = actor) =>
      db.execute(sql`insert into booking_receipts(booking_id,voucher_id,kind,amount_paise,created_by,request_id,request_fingerprint)
        values(${booking},${await voucher(creator)},'token',200000,${creator},${requestId},${fingerprint})`);
    await insert(key, digest);
    await insert(key, digest, other);
    await expect(insert(key, digest)).rejects.toMatchObject({ cause: { code: '23505', constraint: 'booking_receipts_request_unique' } });
    await expect(insert(randomUUID(), null)).rejects.toMatchObject({ cause: { code: '23514', constraint: 'booking_receipts_request_check' } });
    await expect(insert(null, digest)).rejects.toMatchObject({ cause: { code: '23514', constraint: 'booking_receipts_request_check' } });
    await expect(insert(randomUUID(), 'invalid')).rejects.toMatchObject({ cause: { code: '23514', constraint: 'booking_receipts_request_check' } });
  } finally { await drop?.(); rmSync(folder, { recursive: true, force: true }); }
});
