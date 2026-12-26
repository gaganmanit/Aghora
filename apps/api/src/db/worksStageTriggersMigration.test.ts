import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { seed } from './seed.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 2.1: 0139 adds a stage's works trigger and a booking's billing mode, runs twice, and changes no row. */
it('0139 runs twice, and an existing stage keeps works_trigger null', async () => {
  const { db, drop } = await createTestDb();
  try {
    await seed(db, { ownerPhone: '9800000001', ownerPassword: 'owner-pass-1' });
    const [owner] = (await db.execute<{ id: string }>(sql`select id from users limit 1`)).rows;
    const [client] = (await db.execute<{ id: string }>(sql`insert into parties (type, name) values ('client', 'Mrs A. Sharma (fictional)') returning id`)).rows;
    const [project] = (await db.execute<{ id: string }>(sql`insert into projects (code, name, type, site_address, state_code) values ('OLD-1', 'Old job', 'turnkey', 'Bhopal', '23') returning id`)).rows;
    const [booking] = (await db.execute<{ id: string }>(sql`insert into bookings (booking_no, kind, project_id, client_party_id, stage, booking_date, agreement_value_paise, gst_bps, created_by)
      values ('BK/26-27/99999', 'turnkey', ${project!.id}, ${client!.id}, 'pre_booking', '2026-12-01', 1200000, 1800, ${owner!.id}) returning id`)).rows;
    await db.execute(sql`insert into booking_stages (booking_id, line_no, name, bps, amount_paise) values (${booking!.id}, 1, 'Start of work', 10000, 1200000)`);
    const file = readFileSync(join(MIGRATIONS_DIR, '0139_works_stage_triggers.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const [s] = (await db.execute<{ works_trigger: string | null }>(sql`select works_trigger from booking_stages where booking_id = ${booking!.id}`)).rows;
    expect(s!.works_trigger).toBeNull();
    const [b] = (await db.execute<{ billing_mode: string | null }>(sql`select billing_mode from bookings where id = ${booking!.id}`)).rows;
    expect(b!.billing_mode).toBeNull();
    const names = (await db.execute<{ conname: string }>(sql`select conname from pg_constraint where conname in ('booking_stages_works_trigger_check', 'bookings_billing_mode_check') order by conname`)).rows.map((r) => r.conname);
    expect(names).toEqual(['booking_stages_works_trigger_check', 'bookings_billing_mode_check']);
    await expect(db.execute(sql`update booking_stages set works_trigger = 'whenever' where booking_id = ${booking!.id}`)).rejects.toThrow();
    await expect(db.execute(sql`update bookings set billing_mode = 'lump' where id = ${booking!.id}`)).rejects.toThrow();
  } finally {
    await drop();
  }
});
