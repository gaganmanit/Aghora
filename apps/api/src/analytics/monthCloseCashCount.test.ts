import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

// Pass 10, 3.5: month close lists a site with cash in the books and no count in the month.
let w: BillWorld;
beforeAll(async () => {
  w = await billWorld();
  const imprest = (await systemAccount(w.db, '1160')).id;
  await w.db.transaction((tx) => postEntry(tx, {
    date: '2026-11-05', prefix: 'JV', sourceType: 'test', sourceId: randomUUID(), narration: 'Fictional imprest to site',
    lines: [{ accountId: imprest, projectId: w.projectId, debitPaise: 500_000 }, { accountId: w.A['1110']!, creditPaise: 500_000 }],
  }, w.owner));
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

const check = async (month: string) => {
  const res = await call(w.app, w.accountant, 'GET', `/api/dashboard/month-close?month=${month}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().checks.find((c: { id: string }) => c.id === 'site_cash_counted');
};

describe('month close: site cash counted', () => {
  it('site not counted this month is open', async () => {
    const c = await check('2026-11');
    expect(c).toMatchObject({ area: 'Site', title: 'Site cash counted', state: 'open', count: 1, link: '/site-cash' });
    expect(c.detail).toContain('P-1');
    expect(c.detail).not.toContain('P-2');
  });

  it('a count dated in the month clears it', async () => {
    await w.db.execute(
      (await import('drizzle-orm')).sql`insert into site_cash_counts (project_id, counted_on, book_paise, counted_paise, difference_paise, counted_by)
        values (${w.projectId}, '2026-11-30', 500000, 500000, 0, ${w.supervisor.id})`,
    );
    expect(await check('2026-11')).toMatchObject({ state: 'clear', count: 0 });
  });

  it('a month before any cash reached the site is clear', async () => {
    expect(await check('2026-10')).toMatchObject({ state: 'clear' });
  });
});
