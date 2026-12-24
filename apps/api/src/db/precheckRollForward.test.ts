import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { postedBill } from '../bills/testing.js';
import { purchaseBills } from '../db/schema/bills.js';
import { billWorld, type BillWorld } from '../test/fixtures.js';

/**
 * Pass 10 re-review N-3: after a roll-forward from a Pass 9 image, the pre-check's section 11
 * lists posted purchase bills whose journal is not dated their posting date. Run here as written
 * in docs/reviews/pass-10/precheck.sql: 0 for bills posted by Pass 10, 1 for the reviewer's case
 * (a draft moved from 10 Dec to 28 Nov by Pass 9: journal on 28 Nov, posting date left on 10 Dec).
 */
const PRECHECK = fileURLToPath(new URL('../../../../docs/reviews/pass-10/precheck.sql', import.meta.url));

/** The statements of a pre-check section, from its `\echo '== id.` line to the next psql line. */
function section(file: string, id: string): string[] {
  const lines = file.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`\\echo '== ${id}.`));
  expect(start, `section ${id}`).toBeGreaterThan(-1);
  const end = lines.findIndex((l, i) => i > start && (l.startsWith('\\') || l.startsWith('rollback;')));
  return lines.slice(start + 1, end).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
}

let w: BillWorld;
beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

it('section 11 finds a posted bill whose journal is not on its posting date (expect 0 otherwise)', async () => {
  const [count, list] = section(readFileSync(PRECHECK, 'utf8'), '11');
  expect(count).toMatch(/journal_not_on_posting_date_expect_0/);
  const run = async (q: string) => (await w.db.execute(sql.raw(q))).rows as Array<Record<string, unknown>>;
  const counted = async () => Number((await run(count!))[0]!.journal_not_on_posting_date_expect_0);

  const id = await postedBill(w, w.mhVendorId, 'N3-1', '2026-11-28', 1_000_000);
  await postedBill(w, w.mhVendorId, 'N3-2', '2026-12-10', 1_000_000);
  expect(await counted()).toBe(0);
  expect(await run(list!)).toEqual([]);

  // The reviewer's N-3 row: the journal on the bill date (28 Nov), the posting date left on 10 Dec.
  await w.db.update(purchaseBills).set({ postingDate: '2026-12-10' }).where(eq(purchaseBills.id, id));
  expect(await counted()).toBe(1);
  expect(await run(list!)).toMatchObject([{ id, bill_no: 'N3-1', bill_date: '2026-11-28', posting_date: '2026-12-10', journal_date: '2026-11-28' }]);
});
