import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../test/helpers.js';
import type { Db, Tx } from './client.js';
import { CHART_OF_ACCOUNTS, seed } from './seed.js';
import { accounts, journalEntries, journalLines } from './schema/accounting.js';
import { users } from './schema/identity.js';
import { systemAccount } from '../accounting/accounts.js';
import { getSetting, setSetting } from '../masters/settings.js';
import { verifyPassword } from '../auth/password.js';

let t: Awaited<ReturnType<typeof createTestDb>>;
let db: Db;
let ownerId: string;

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
  await seed(db, { ownerPhone: '9800000001', ownerPassword: 'owner-pass-1' });
  const [owner] = await db.select().from(users);
  ownerId = owner!.id;
});

afterAll(async () => {
  await t.drop();
});

/** Postgres error (with SQLSTATE code + message) thrown by a promise, or undefined. */
async function pgError(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { code?: string; message: string; cause?: { code?: string; message: string } };
    return err.cause ?? err;
  }
  throw new Error('expected the operation to fail');
}

let entrySeq = 0;
async function insertEntry(
  tx: Tx,
  lines: Array<{ code: string; debit?: number; credit?: number }>,
): Promise<string> {
  entrySeq += 1;
  const [entry] = await tx
    .insert(journalEntries)
    .values({
      entryNo: `JV/26-27/${String(entrySeq).padStart(5, '0')}`,
      fy: '26-27',
      date: '2026-12-11',
      narration: 'test',
      sourceType: 'test',
      createdBy: ownerId,
    })
    .returning();
  for (const l of lines) {
    const acc = await systemAccount(tx, l.code);
    await tx.insert(journalLines).values({
      entryId: entry!.id,
      accountId: acc.id,
      debitPaise: l.debit ?? 0,
      creditPaise: l.credit ?? 0,
    });
  }
  return entry!.id;
}

async function entryCount(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(journalEntries);
  return r!.n;
}

describe('migrations', () => {
  it('apply on a fresh database and create the core tables', async () => {
    const res = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public'`,
    );
    const names = res.rows.map((r) => r.table_name);
    for (const tbl of [
      'users',
      'sessions',
      'user_projects',
      'settings',
      'projects',
      'parties',
      'accounts',
      'fiscal_periods',
      'number_series',
      'journal_entries',
      'journal_lines',
      'approval_actions',
      'audit_log',
      'attachments',
      'vouchers',
      'voucher_lines',
    ]) {
      expect(names).toContain(tbl);
    }
  });
});

describe('seed', () => {
  it('creates the chart of accounts with 40+ accounts', async () => {
    const all = await db.select().from(accounts);
    expect(all.length).toBeGreaterThanOrEqual(40);
    expect(all).toHaveLength(CHART_OF_ACCOUNTS.length);
    const wages = all.find((a) => a.code === '5200')!;
    expect(wages).toMatchObject({ name: 'Direct Labour Wages', kind: 'expense', requiresProject: true });
  });

  it('sets flags, parents and control party types', async () => {
    const byCode = new Map((await db.select().from(accounts)).map((a) => [a.code, a]));
    const id = (code: string) => byCode.get(code)!.id;
    expect(byCode.get('1000')).toMatchObject({ isGroup: true, parentId: null, kind: 'asset' });
    expect(byCode.get('1110')).toMatchObject({ isCashBank: true, parentId: id('1100'), isGroup: false });
    expect(byCode.get('1160')).toMatchObject({ isCashBank: true });
    expect(byCode.get('1120')).toMatchObject({ isGroup: true, parentId: id('1100') });
    expect(byCode.get('1140')!.controlPartyType).toBe('vendor,contractor');
    expect(byCode.get('2110')!.controlPartyType).toBe('vendor,contractor');
    expect(byCode.get('1130')!.controlPartyType).toBe('client');
    expect(byCode.get('2120')!.controlPartyType).toBe('labour');
    expect(byCode.get('3100')).toMatchObject({ isGroup: true, kind: 'equity', parentId: id('3000') });
    expect(byCode.get('4100')).toMatchObject({ requiresProject: true, kind: 'income' });
    expect(byCode.get('5960')).toMatchObject({ requiresProject: false, parentId: id('5000') });
    for (const code of ['5100', '5200', '5300', '5400', '5500', '5600']) {
      expect(byCode.get(code)!.requiresProject).toBe(true);
    }
    for (const code of ['5800', '5850', '5900', '5950', '4200']) {
      expect(byCode.get(code)!.requiresProject).toBe(false);
    }
  });

  it('seeds settings', async () => {
    expect(await getSetting<string>(db, 'company.name')).toBe('Aghora Buildcon');
    expect(await getSetting<string>(db, 'company.state_code')).toBe('23');
    expect(await getSetting<string | null>(db, 'company.gstin')).toBeNull();
    expect(await getSetting<number[]>(db, 'gst.rates')).toEqual([0, 100, 150, 500, 1200, 1800, 2800, 4000]);
    expect(await getSetting<boolean>(db, 'approval.owner_self_approve')).toBe(true);
    expect(await getSetting<number>(db, 'labour.hours_per_day')).toBe(8);
    expect(await getSetting<number>(db, 'labour.ot_multiplier')).toBe(1);
  });

  it('setSetting/getSetting round-trip numeric-looking strings, JSON null and objects', async () => {
    await setSetting(db, 'test.str', '23');
    await setSetting(db, 'test.null', null);
    await setSetting(db, 'test.obj', { a: [1, 'x'] });
    expect(await getSetting(db, 'test.str')).toBe('23');
    expect(await getSetting(db, 'test.null')).toBeNull();
    expect(await getSetting(db, 'test.obj')).toEqual({ a: [1, 'x'] });
    await setSetting(db, 'test.str', 'replaced');
    expect(await getSetting(db, 'test.str')).toBe('replaced');
  });

  it('getSetting throws for an unknown key', async () => {
    await expect(getSetting(db, 'no.such.key')).rejects.toThrow(/no\.such\.key/);
  });

  it('creates the first owner with a hashed password', async () => {
    const all = await db.select().from(users);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ phone: '9800000001', role: 'owner', active: true });
    expect(all[0]!.passwordHash).not.toContain('owner-pass-1');
    expect(await verifyPassword(all[0]!.passwordHash, 'owner-pass-1')).toBe(true);
  });

  it('is idempotent: re-running keeps counts, keeps edited settings, adds no second owner', async () => {
    const before = await db.select({ n: sql<number>`count(*)::int` }).from(accounts);
    await setSetting(db, 'company.name', 'Aghora Buildcon LLP');
    await seed(db, { ownerPhone: '9800000002', ownerPassword: 'another-pass' });
    const after = await db.select({ n: sql<number>`count(*)::int` }).from(accounts);
    expect(after[0]!.n).toBe(before[0]!.n);
    expect(await getSetting<string>(db, 'company.name')).toBe('Aghora Buildcon LLP');
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it('systemAccount returns the account and throws for an unknown code', async () => {
    expect((await systemAccount(db, '1110')).name).toBe('Cash in Hand');
    await expect(systemAccount(db, '9999')).rejects.toThrow(/9999/);
  });
});

describe('journal integrity triggers', () => {
  it('commits a balanced entry (100/100)', async () => {
    const before = await entryCount();
    await db.transaction(async (tx) => {
      await insertEntry(tx, [
        { code: '5800', debit: 100 },
        { code: '1110', credit: 100 },
      ]);
    });
    expect(await entryCount()).toBe(before + 1);
  });

  it('rejects an unbalanced entry (one line, debit 100) at commit', async () => {
    const before = await entryCount();
    let insertedWithoutError = false;
    const err = await pgError(
      db.transaction(async (tx) => {
        await insertEntry(tx, [{ code: '5800', debit: 100 }]);
        insertedWithoutError = true; // the deferred check fires only at commit
      }),
    );
    expect(insertedWithoutError).toBe(true);
    expect(err.message).toMatch(/at least 2 lines/i);
    expect(await entryCount()).toBe(before);
  });

  it('rejects two lines that do not balance (100 vs 90)', async () => {
    const before = await entryCount();
    const err = await pgError(
      db.transaction(async (tx) => {
        await insertEntry(tx, [
          { code: '5800', debit: 100 },
          { code: '1110', credit: 90 },
        ]);
      }),
    );
    expect(err.message).toMatch(/unbalanced/i);
    expect(await entryCount()).toBe(before);
  });

  it('rejects an entry with no lines', async () => {
    const before = await entryCount();
    const err = await pgError(
      db.transaction(async (tx) => {
        await insertEntry(tx, []);
      }),
    );
    expect(err.message).toMatch(/at least 2/i);
    expect(await entryCount()).toBe(before);
  });

  it('rejects a line with both debit and credit, or neither', async () => {
    for (const bad of [
      { code: '5800', debit: 100, credit: 100 },
      { code: '5800', debit: 0, credit: 0 },
      { code: '5800', debit: -100 },
    ]) {
      const err = await pgError(
        db.transaction(async (tx) => {
          await insertEntry(tx, [bad, { code: '1110', credit: 100 }]);
        }),
      );
      expect(err.code).toBe('23514'); // check_violation
    }
  });

  it('blocks UPDATE and DELETE on journal_lines and journal_entries', async () => {
    let entryId = '';
    await db.transaction(async (tx) => {
      entryId = await insertEntry(tx, [
        { code: '5800', debit: 500 },
        { code: '1110', credit: 500 },
      ]);
    });
    const updLine = await pgError(
      db.update(journalLines).set({ debitPaise: 600 }).where(eq(journalLines.entryId, entryId)),
    );
    expect(updLine.message).toMatch(/append-only/);
    const delLine = await pgError(db.delete(journalLines).where(eq(journalLines.entryId, entryId)));
    expect(delLine.message).toMatch(/append-only/);
    const updEntry = await pgError(
      db.update(journalEntries).set({ narration: 'changed' }).where(eq(journalEntries.id, entryId)),
    );
    expect(updEntry.message).toMatch(/append-only/);
    const delEntry = await pgError(db.delete(journalEntries).where(eq(journalEntries.id, entryId)));
    expect(delEntry.message).toMatch(/append-only/);
  });

  it('blocks TRUNCATE on journal_entries, journal_lines and audit_log, also via CASCADE', async () => {
    for (const stmt of [
      'truncate journal_lines',
      'truncate journal_entries cascade',
      'truncate audit_log',
      'truncate accounts cascade',
    ]) {
      const err = await pgError(db.execute(sql.raw(stmt)));
      expect(err.message, stmt).toMatch(/append-only: TRUNCATE is not allowed/);
    }
    expect((await db.select().from(journalEntries)).length).toBeGreaterThan(0);
  });
});
