import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { createTestDb, withTx } from '../test/helpers.js';
import { seed } from '../db/seed.js';
import type { Db } from '../db/client.js';
import { numberSeries } from '../db/schema/accounting.js';
import { users } from '../db/schema/identity.js';
import { accountByCode } from './accounts.js';
import { nextNumber } from './numbering.js';
import { postEntry, type PostEntryInput } from './posting.js';

let t: Awaited<ReturnType<typeof createTestDb>>;
let db: Db;
let actor: { id: string; role: 'owner' };
let cash: string;
let office: string;

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
  await seed(db, { ownerPhone: '9800000001', ownerPassword: 'owner-pass-1' });
  const [owner] = await db.select().from(users);
  actor = { id: owner!.id, role: 'owner' };
  cash = (await accountByCode(db, '1110')).id;
  office = (await accountByCode(db, '5800')).id;
});

afterAll(async () => {
  await t.drop();
});

function jv(date: string, amount = 1000): PostEntryInput {
  return {
    date,
    narration: 'numbering test',
    sourceType: 'test',
    sourceId: randomUUID(),
    prefix: 'JV',
    lines: [
      { accountId: office, debitPaise: amount },
      { accountId: cash, creditPaise: amount },
    ],
  };
}

async function seriesNext(prefix: string, fy: string): Promise<number | undefined> {
  const [row] = await db
    .select({ next: numberSeries.next })
    .from(numberSeries)
    .where(and(eq(numberSeries.prefix, prefix), eq(numberSeries.fy, fy)));
  return row?.next;
}

describe('nextNumber', () => {
  it('starts each (prefix, FY) series at 00001 and counts up', async () => {
    expect(await withTx(db, (tx) => nextNumber(tx, 'NA', '26-27'))).toBe('NA/26-27/00001');
    expect(await withTx(db, (tx) => nextNumber(tx, 'NA', '26-27'))).toBe('NA/26-27/00002');
    expect(await withTx(db, (tx) => nextNumber(tx, 'NA', '27-28'))).toBe('NA/27-28/00001');
    expect(await withTx(db, (tx) => nextNumber(tx, 'NB', '26-27'))).toBe('NB/26-27/00001');
    expect(await seriesNext('NA', '26-27')).toBe(3);
  });

  it('a rolled-back transaction gives its number back (no gaps)', async () => {
    await expect(
      withTx(db, async (tx) => {
        expect(await nextNumber(tx, 'NC', '26-27')).toBe('NC/26-27/00001');
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await withTx(db, (tx) => nextNumber(tx, 'NC', '26-27'))).toBe('NC/26-27/00001');
  });

  it('rejects a malformed prefix or FY', async () => {
    for (const [prefix, fy] of [
      ['pv', '26-27'],
      ['P/V', '26-27'],
      ['', '26-27'],
      ['ABCDE', '26-27'],
      ['PV', '2026'],
    ] as const) {
      await expect(withTx(db, (tx) => nextNumber(tx, prefix, fy)), `${prefix} ${fy}`).rejects.toThrow();
    }
  });
});

describe('postEntry numbering', () => {
  it('20 parallel postings in 20 open transactions get exactly JV/26-27/00001..00020', async () => {
    const N = 20;
    let arrived = 0;
    let allOpen!: () => void;
    const barrier = new Promise<void>((resolve) => (allOpen = resolve));

    const results = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        db.transaction(async (tx) => {
          // Each transaction holds its own connection and has begun before any posts.
          await tx.execute(sql`select 1`);
          arrived += 1;
          if (arrived === N) allOpen();
          await barrier;
          return postEntry(tx, jv('2026-12-11', 100 + i), actor);
        }),
      ),
    );

    const numbers = results.map((r) => r.entryNo).sort();
    expect(numbers).toEqual(Array.from({ length: N }, (_, i) => `JV/26-27/${String(i + 1).padStart(5, '0')}`));
    expect(new Set(results.map((r) => r.entryId)).size).toBe(N);
    expect(await seriesNext('JV', '26-27')).toBe(N + 1);
  });

  it('numbers by the financial year of the entry date (FY rollover on 1 April)', async () => {
    const april = await withTx(db, (tx) => postEntry(tx, jv('2027-04-01'), actor));
    expect(april.entryNo).toBe('JV/27-28/00001');
    const march = await withTx(db, (tx) => postEntry(tx, jv('2027-03-31'), actor));
    expect(march.entryNo).toBe('JV/26-27/00021');
  });
});
