import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertPeriodOpen, lockOpeningExclusive } from '../accounting/periods.js';
import type { Db } from '../db/client.js';
import { createTestDb } from '../test/helpers.js';
import { backendPid, waitForBlocked } from '../test/locks.js';
import { lockStock } from './stock.js';

/**
 * Pass 11 re-review N-3: a stock posting (issue, transfer, audit, wastage) and the opening's approval
 * take the opening lock and a stock lock in the same order, opening first, so they cannot deadlock.
 * Before the fix a stock issue took the stock lock and then, in postEntry, the opening lock shared,
 * while the approval took the opening lock exclusive and then the stock lock of its opening stock.
 */

let t: Awaited<ReturnType<typeof createTestDb>>;
let db: Db;
beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
}, 90_000);
afterAll(async () => {
  await t?.drop();
});

describe('lockStock and the opening lock', () => {
  it("a stock issue and the opening's approval on the same site and item do not deadlock", async () => {
    const projectId = randomUUID();
    const itemId = randomUUID();
    let entered!: () => void;
    let release!: () => void;
    let approver = 0;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    const hold = new Promise<void>((resolve) => (release = resolve));
    const order: string[] = [];

    // The opening's approval: the opening lock exclusive, then (its opening stock) the stock lock.
    const approval = db.transaction(async (tx) => {
      await lockOpeningExclusive(tx);
      approver = await backendPid(tx);
      entered();
      await hold;
      await lockStock(tx, projectId, itemId);
      order.push('approval');
    });
    await inside;
    // A stock issue: the stock lock, then its posting (the opening lock shared, then the month).
    const issue = db.transaction(async (tx) => {
      await lockStock(tx, projectId, itemId);
      await assertPeriodOpen(tx, '2026-12-10');
      order.push('issue');
    });
    await waitForBlocked(db, { by: approver, what: 'The stock issue' });
    release();
    const results = await Promise.allSettled([approval, issue]);
    expect(results.map((r) => (r.status === 'rejected' ? String(r.reason) : 'ok'))).toEqual(['ok', 'ok']);
    expect(order).toEqual(['approval', 'issue']);
  });
});
