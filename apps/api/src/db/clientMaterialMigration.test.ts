import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 12, 3.9: 0149 adds the client's material moves, and runs twice. */
it('0149 runs twice with its checks in place', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0149_client_material.sql'), 'utf8');
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const names = (await db.execute<{ conname: string }>(sql.raw(`select conname from pg_constraint where conrelid = 'client_material_moves'::regclass and contype = 'c' order by conname`))).rows.map((r) => r.conname);
    expect(names).toEqual(['client_material_moves_kind_check', 'client_material_moves_photo_check', 'client_material_moves_qty_check', 'client_material_moves_request_check']);
    const idx = (await db.execute<{ indexname: string }>(sql.raw(`select indexname from pg_indexes where tablename = 'client_material_moves' order by indexname`))).rows.map((r) => r.indexname);
    expect(idx).toEqual(expect.arrayContaining(['client_material_moves_request_unique', 'client_material_moves_booking_idx']));
  } finally {
    await drop();
  }
});
