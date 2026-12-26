import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, reverseEntry, type PostLine } from '../accounting/posting.js';
import { voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { depreciationSheet } from './depreciation.js';

/**
 * Pass 10 review I-3: a reversed asset entry is neither an addition nor a sale. The reviewer's case:
 * the tools ledger (1220) has no opening; ₹1,00,000 of tools is posted on 10 Dec, reversed on 12 Dec
 * ("wrong ledger") and entered again on 15 Dec. At 15% the sheet gives ₹15,000, not ₹30,000.
 */
let w: VoucherWorld;
let plant: string;
let tools: string;
const owner = () => ({ id: w.owner.id, role: 'owner' as const });

async function post(date: string, narration: string, lines: PostLine[]) {
  const id = crypto.randomUUID();
  return w.db.transaction((tx) => postEntry(tx, { date, narration, sourceType: 'test', sourceId: id, prefix: 'JV', lines }, owner()));
}
const reverse = (entryId: string, date: string) => w.db.transaction((tx) => reverseEntry(tx, entryId, { date, reason: 'Wrong ledger' }, owner()));

beforeAll(async () => {
  w = await voucherWorld();
  plant = (await systemAccount(w.db, '1210')).id;
  tools = (await systemAccount(w.db, '1220')).id;
  const cash = w.A['1110']!;
  const bought = await post('2026-12-10', 'Shuttering bought', [{ accountId: tools, debitPaise: 10_000_000 }, { accountId: cash, creditPaise: 10_000_000 }]);
  await reverse(bought.entryId, '2026-12-12');
  await post('2026-12-15', 'Shuttering bought', [{ accountId: tools, debitPaise: 10_000_000 }, { accountId: cash, creditPaise: 10_000_000 }]);
  // Plant: ₹2,00,000 brought in; ₹50,000 of it was a 2025-26 entry reversed in 2026-27; a ₹30,000 sale in the year.
  await post('2026-03-20', 'Mixer bought', [{ accountId: plant, debitPaise: 15_000_000 }, { accountId: cash, creditPaise: 15_000_000 }]);
  const wrong = await post('2026-03-25', 'Vibrator bought', [{ accountId: plant, debitPaise: 5_000_000 }, { accountId: cash, creditPaise: 5_000_000 }]);
  await reverse(wrong.entryId, '2026-05-02');
  await post('2026-09-01', 'Old pump sold', [{ accountId: cash, debitPaise: 3_000_000 }, { accountId: plant, creditPaise: 3_000_000 }]);
  // A sale entered and reversed in the year is not a sale either.
  const sale = await post('2026-10-01', 'Mixer sold (entered in error)', [{ accountId: cash, debitPaise: 4_000_000 }, { accountId: plant, creditPaise: 4_000_000 }]);
  await reverse(sale.entryId, '2026-10-03');
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('review I-3: reversed asset entries', () => {
  it('the reviewer\'s ₹1,00,000 case gives ₹15,000 and one addition', async () => {
    const s = await depreciationSheet(w.db, '26-27', { rates: [{ accountId: tools, rateBps: 1500 }], halfRate: [] });
    const row = s.rows.find((r) => r.accountId === tools)!;
    expect(row.additions).toHaveLength(1);
    expect(row.additions[0]).toMatchObject({ date: '2026-12-15', amountPaise: 10_000_000 });
    expect(row).toMatchObject({ openingPaise: 0, salesPaise: 0, earlierReversedPaise: 0, depreciationPaise: 1_500_000, closingPaise: 8_500_000 });
  });

  it('an earlier year\'s entry reversed in the year comes off the opening block, and only a real sale is a sale', async () => {
    const s = await depreciationSheet(w.db, '26-27', { rates: [{ accountId: plant, rateBps: 1500 }], halfRate: [] });
    const row = s.rows.find((r) => r.accountId === plant)!;
    expect(row).toMatchObject({ openingPaise: 20_000_000, additions: [], salesPaise: 3_000_000, earlierReversedPaise: 5_000_000 });
    // (2,00,000 − 30,000 − 50,000) × 15% = 18,000; closing 1,20,000 − 18,000.
    expect(row.depreciationPaise).toBe(1_800_000);
    expect(row.closingPaise).toBe(10_200_000);
  });
});
