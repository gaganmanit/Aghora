import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../test/helpers.js';
import { MIGRATIONS_DIR, runMigrations } from './migrate.js';
import { CHART_OF_ACCOUNTS, seed } from './seed.js';
import { accounts } from './schema/accounting.js';
import { systemAccount } from '../accounting/accounts.js';
import type { Db } from './client.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** The chart that production's seed (migrations 0000-0010) kept on every start. */
const PRODUCTION_CODES = new Set([
  '1000', '1100', '1110', '1120', '1130', '1140', '1150', '1160', '1170', '1171', '1172', '1180', '1190', '1195',
  '1200', '1210', '1220', '2000', '2100', '2110', '2120', '2130', '2131', '2132', '2140', '2150', '2160', '2170',
  '3000', '3100', '3200', '4000', '4100', '4200', '5000', '5100', '5200', '5300', '5400', '5500', '5600', '5800',
  '5850', '5900', '5950', '5960',
]);

/** A database migrated only to 0010, as production is today. */
async function dbAt0010(): Promise<Db> {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-0010-'));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: Array<{ idx: number; tag: string }> };
  for (const e of journal.entries.filter((x) => x.idx > 10)) rmSync(join(dir, `${e.tag}.sql`));
  journal.entries = journal.entries.filter((e) => e.idx <= 10);
  writeFileSync(journalPath, JSON.stringify(journal));
  const t = await createTestDb({ migrationsFolder: dir });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  cleanups.push(() => t.drop());
  return t.db;
}

/** Production's chart as its seed left it (no system_key column exists at 0010). */
async function productionChart(db: Db): Promise<void> {
  for (const a of CHART_OF_ACCOUNTS.filter((x) => PRODUCTION_CODES.has(x.code))) {
    const kind = ({ '1': 'asset', '2': 'liability', '3': 'equity', '4': 'income', '5': 'expense' } as const)[a.code[0] as '1'];
    await db.execute(sql`
      insert into accounts (code, name, kind, parent_id, is_group, control_party_type, requires_project, is_cash_bank)
      values (${a.code}, ${a.name}, ${kind}, (select id from accounts where code = ${a.parent}), ${a.group ?? false},
              ${a.controlPartyType ?? null}, ${a.requiresProject ?? false}, ${a.cashBank ?? false})`);
  }
}

function recorder() {
  const warnings: string[] = [];
  return { warnings, log: { warn: (m: string) => warnings.push(m) } };
}

describe('seed on a production database (0010 with data)', () => {
  it('never renames or retypes a ledger that holds a new system code; the system account goes on a free code', async () => {
    const db = await dbAt0010();
    await productionChart(db);
    // The owner's own ledger, created through Masters on a code release-1 later wanted for JV land deposits.
    await db.execute(sql`
      insert into accounts (code, name, kind, parent_id, is_cash_bank)
      values ('1400', 'HDFC Fixed Deposit', 'asset', (select id from accounts where code = '1100'), true)`);

    await runMigrations(db);
    const { warnings, log } = recorder();
    await seed(db, { log });

    const [fd] = await db.select().from(accounts).where(eq(accounts.code, '1400'));
    expect(fd).toMatchObject({ name: 'HDFC Fixed Deposit', kind: 'asset', isCashBank: true, systemKey: null });

    const jvDeposits = await systemAccount(db, '1400');
    expect(jvDeposits).toMatchObject({ code: '1401', name: 'JV Land Refundable Deposits', isCashBank: false, systemKey: '1400' });
    expect(warnings.join('\n')).toMatch(/code 1400 is already used by the ledger "HDFC Fixed Deposit".*code 1401/);

    // The accounts production already had are the seed's own, on their codes.
    for (const code of PRODUCTION_CODES) expect((await systemAccount(db, code)).code).toBe(code);
    // Every system account exists exactly once.
    for (const a of CHART_OF_ACCOUNTS) expect((await systemAccount(db, a.code)).name).toBe(a.name);

    // A second start changes nothing and warns no more.
    const before = await db.select().from(accounts).orderBy(accounts.code);
    const again = recorder();
    await seed(db, { log: again.log });
    expect(await db.select().from(accounts).orderBy(accounts.code)).toEqual(before);
    expect(again.warnings).toEqual([]);
  });

  it('adopts a ledger identical to the seed definition (a database the release-1 seed already ran on)', async () => {
    const db = await dbAt0010();
    await productionChart(db);
    await db.execute(sql`
      insert into accounts (code, name, kind, parent_id, requires_project)
      values ('5610', 'Material Wastage', 'expense', (select id from accounts where code = '5000'), true)`);
    await runMigrations(db);
    const { warnings, log } = recorder();
    await seed(db, { log });
    const wastage = await systemAccount(db, '5610');
    expect(wastage.code).toBe('5610');
    expect(await db.select().from(accounts).where(eq(accounts.name, 'Material Wastage'))).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('keeps a seed-owned account current but never moves it off its code', async () => {
    const db = await dbAt0010();
    await productionChart(db);
    await runMigrations(db);
    await seed(db);
    await db.update(accounts).set({ name: 'Old name' }).where(eq(accounts.systemKey, '5100'));
    await seed(db);
    expect(await systemAccount(db, '5100')).toMatchObject({ code: '5100', name: 'Materials' });
  });
});
