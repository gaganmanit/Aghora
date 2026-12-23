import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { postEntry } from '../accounting/posting.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { getSetting, setSetting } from '../masters/settings.js';
import { createTestDb } from '../test/helpers.js';
import { voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { evaluateEscalations } from './escalations.js';

/**
 * Review I-4: with live postings from April 2025 and no filing records, the first escalation run
 * must not open a ticket for every month since then. `compliance.start_period` defaults to the
 * month the migration runs (0074), and a null setting means the current month.
 */
let w: VoucherWorld;
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'statutory_due'), eq(escalationTickets.status, 'open')));

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'compliance.start_period', null);
  await w.db.transaction((tx) =>
    postEntry(tx, {
      date: '2025-04-01', narration: 'Opening balance (fictional)', sourceType: 'opening_fixture', sourceId: randomUUID(), prefix: 'JV',
      lines: [{ accountId: w.A['5800']!, debitPaise: 10_000 }, { accountId: w.A['1110']!, creditPaise: 10_000 }],
    }, { id: w.owner.id, role: 'owner' }),
  );
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('compliance start month (I-4)', () => {
  it('a null start month tracks from the current month, so old months raise no ticket', async () => {
    // Before the fix: 57 tickets (three a month since April 2025), all at the owner's level.
    await evaluateEscalations(w.db, new Date('2026-12-16T06:00:00Z'));
    expect(await open()).toEqual([]);
  });

  it('the owner can still choose an earlier month in Settings', async () => {
    await setSetting(w.db, 'compliance.start_period', '2026-11');
    await evaluateEscalations(w.db, new Date('2027-01-05T06:00:00Z'));
    expect((await open()).map((t) => t.entityId)).toEqual(expect.arrayContaining(['gstr1:2026-11', 'gstr3b:2026-11', 'tds_deposit:2026-11']));
  });
});

describe('migration 0074 sets the start month only when it is empty', () => {
  const before0074 = async () => {
    const folder = mkdtempSync(join(tmpdir(), 'aghora-0074-'));
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < '0074');
    writeFileSync(path, JSON.stringify(journal));
    const fixture = await createTestDb({ migrationsFolder: folder });
    return { ...fixture, folder };
  };
  const thisMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);

  it('null becomes this month (IST); a month the owner chose is kept; a missing row is added', async () => {
    for (const [stored, expected] of [['null', thisMonth()], ['"2026-04"', '2026-04'], [null, thisMonth()]] as const) {
      const f = await before0074();
      try {
        if (stored !== null) await f.db.execute(sql`insert into settings (key, value) values ('compliance.start_period', ${stored}::jsonb)`);
        await runMigrations(f.db);
        expect(await getSetting(f.db, 'compliance.start_period')).toBe(expected);
        await runMigrations(f.db);
        expect(await getSetting(f.db, 'compliance.start_period')).toBe(expected);
      } finally {
        await f.drop();
        rmSync(f.folder, { recursive: true, force: true });
      }
    }
  }, 120_000);
});
