import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';

it('preserves existing issued certificates without inventing a historical snapshot', async () => {
  const folder = mkdtempSync(join(process.cwd(), 'handover-migration-fixture-'));
  let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const journalFile = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 31);
    writeFileSync(journalFile, JSON.stringify(journal));
    const ctx = await createTestDb({ migrationsFolder: folder });
    drop = ctx.drop;
    const db = ctx.db;
    const user = (await db.execute<{ id: string }>(sql`insert into users(name,phone,password_hash,role) values('Fictional legacy maker','9800010055','unusable-fixture','supervisor') returning id`)).rows[0]!.id;
    const site = (await db.execute<{ id: string }>(sql`insert into projects(code,name,type,site_address,state_code) values('LEG-HC','Fictional legacy site','turnkey','Fictional site','23') returning id`)).rows[0]!.id;
    const legacy = (await db.execute<{ id: string }>(sql`
      insert into handovers(doc_no,project_id,unit,unit_key,handover_date,received_by,dlp_months,dlp_ends_on,checklist,status,issued_at,created_by)
      values('HC/26-27/00001',${site},'Villa 1','villa 1','2026-12-11','Fictional recipient',12,'2027-12-10','[]','posted',now(),${user}) returning id
    `)).rows[0]!.id;
    const before = (await db.execute(sql`select to_jsonb(g) as row from handovers g where id=${legacy}`)).rows[0]!.row;
    await runMigrations(db);
    const after = (await db.execute<{ row: Record<string, unknown> }>(sql`select to_jsonb(g) as row from handovers g where id=${legacy}`)).rows[0]!.row;
    // Pass 9, 4.3 (0089) adds the dues acknowledgement, and review I-2 (0091) the booking link,
    // empty on every earlier handover.
    // Pass 10 (0110) adds the defect repair source, the filed papers and the end inspection, all empty.
    const { certificate_snapshot, dues_ack_paise, dues_ack_note, dues_ack_by, booking_id, no_booking_reason, dlp_source, dlp_reason, dlp_agreement_no, signed_certificate_document_id, test_records_document_id, dlp_end_inspected_on, dlp_end_note, kind, ...previous } = after;
    expect([dlp_source, dlp_reason, dlp_agreement_no, signed_certificate_document_id, test_records_document_id, dlp_end_inspected_on, dlp_end_note]).toEqual([null, null, null, null, null, null, null]);
    // Pass 12, 3.11: an existing handover reads kind 'unit'.
    expect(kind).toBe('unit');
    expect(previous).toEqual(before);
    expect(certificate_snapshot).toBeNull();
    expect([dues_ack_paise, dues_ack_note, dues_ack_by]).toEqual([null, null, null]);
    expect([booking_id, no_booking_reason]).toEqual([null, null]);
    await runMigrations(db);
    expect((await db.execute(sql`select count(*)::int as n from handovers`)).rows[0]!.n).toBe(1);
  } finally {
    await drop?.();
    rmSync(folder, { recursive: true, force: true });
  }
});
