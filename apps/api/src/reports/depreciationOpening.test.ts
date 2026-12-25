import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { depreciationSheet } from './depreciation.js';

/**
 * Pass 11 review M-4: assets brought in by the opening (dated its start day, inside the year) are the
 * block the year starts with, not additions of the year. CA to confirm.
 */
let w: VoucherWorld;
let plant: string;

beforeAll(async () => {
  w = await voucherWorld();
  plant = (await systemAccount(w.db, '1210')).id;
  // The opening's journal as on 1 December 2026 holds a mixer of ₹1,00,000 (the posted opening's own entry).
  await w.db.transaction((tx) =>
    postEntry(tx, {
      date: '2026-12-01', narration: 'Opening balances as on 1 Dec 2026', sourceType: 'opening_balance', sourceId: crypto.randomUUID(), prefix: 'OB',
      lines: [{ accountId: plant, debitPaise: 10_000_000 }, { accountId: w.A['1110']!, creditPaise: 10_000_000 }],
    }, { id: w.owner.id, role: 'owner' }),
  );
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('depreciation and the opening (review M-4)', () => {
  it('the opening\'s assets are the opening block, at the full rate', async () => {
    const s = await depreciationSheet(w.db, '26-27', { rates: [{ accountId: plant, rateBps: 1500 }], halfRate: [] });
    const row = s.rows.find((r) => r.accountId === plant)!;
    expect(row).toMatchObject({ openingPaise: 10_000_000, additions: [], depreciationPaise: 1_500_000, closingPaise: 8_500_000 });
  });
});
