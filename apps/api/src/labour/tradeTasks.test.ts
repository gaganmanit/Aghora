import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRADE_LABEL } from '@aghora/shared';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, worksJob } from '../works/billFixture.js';
import { labourCostByTrade } from './tradeCost.js';

/** Pass 12, 3.5: own labour cost by trade, from the trade of the work. Fictional names and rates. */
let w: VoucherWorld;
let n = 0;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const BRICK_PAINT = [
  { trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', qty: '10', ratePaise: 750_000 },
  { trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000', ratePaise: 1_200 },
];

async function labourer(rate: number) {
  const [p] = await w.db.insert(parties).values({ type: 'labour', name: `Gopal ${++n} (fictional)`, dailyRatePaise: rate }).returning({ id: parties.id });
  return p!.id;
}
const mark = (projectId: string, date: string, partyId: string, status: 'P' | 'H', taskId: string | null) =>
  go(w.manager, 'PUT', `/api/projects/${projectId}/attendance/${date}`, { entries: [{ partyId, status, otHours: '0', taskId }] });
async function postedSheet(projectId: string, from: string, to: string) {
  const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId, from, to }), 201);
  ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/wage-sheets/${sheet.id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheet.id}/approve`, {}));
}
async function wageCost(projectId: string) {
  const [r] = await w.db
    .select({ paise: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.code, '5200'), eq(journalLines.projectId, projectId)));
  return r!.paise;
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('own labour cost by trade (3.5)', () => {
  it('a brickwork and painting job offers two trade tasks, made once', async () => {
    const j = await worksJob(w, BRICK_PAINT);
    const first = ok(await go(w.supervisor, 'GET', `/api/projects/${j.booking.projectId}/tasks`));
    const again = ok(await go(w.supervisor, 'GET', `/api/projects/${j.booking.projectId}/tasks`));
    expect(first).toHaveLength(2);
    expect(again.map((t: { id: string }) => t.id).sort()).toEqual(first.map((t: { id: string }) => t.id).sort());
    expect(first.map((t: { name: string; trade: string; active: boolean }) => [t.name, t.trade, t.active]).sort()).toEqual(
      [[TRADE_LABEL.brickwork, 'brickwork', true], [TRADE_LABEL.painting, 'painting', true]].sort(),
    );
  });

  it("wages of ten rows split across two trades and match the project's wage cost", async () => {
    const j = await worksJob(w, BRICK_PAINT);
    const p = j.booking.projectId;
    const tasks = ok(await go(w.supervisor, 'GET', `/api/projects/${p}/tasks`)) as Array<{ id: string; trade: string }>;
    const brick = tasks.find((t) => t.trade === 'brickwork')!.id;
    const paint = tasks.find((t) => t.trade === 'painting')!.id;
    const [a, b, c] = [await labourer(80_000), await labourer(60_000), await labourer(70_000)];
    const days = ['2026-04-01', '2026-04-02', '2026-04-03', '2026-04-04', '2026-04-06'];
    // a: 3 days brickwork and a half day painting; b: 4 days painting and a half day brickwork; c: a day of brickwork.
    for (const d of days.slice(0, 3)) ok(await mark(p, d, a, 'P', brick));
    ok(await mark(p, days[3]!, a, 'H', paint));
    for (const d of days.slice(0, 4)) ok(await mark(p, d, b, 'P', paint));
    ok(await mark(p, days[4]!, b, 'H', brick));
    ok(await mark(p, days[0]!, c, 'P', brick));
    await postedSheet(p, '2026-04-01', '2026-04-06');
    const byTrade = await labourCostByTrade(w.db, p);
    expect(byTrade).toEqual([
      { trade: 'brickwork', label: TRADE_LABEL.brickwork, paise: 240_000 + 30_000 + 70_000 },
      { trade: 'painting', label: TRADE_LABEL.painting, paise: 40_000 + 240_000 },
    ]);
    expect(byTrade.reduce((s, r) => s + r.paise, 0)).toBe(await wageCost(p));
  });

  it('a row with no trade is Not assigned', async () => {
    const j = await worksJob(w, BRICK_PAINT);
    const p = j.booking.projectId;
    const tasks = ok(await go(w.supervisor, 'GET', `/api/projects/${p}/tasks`)) as Array<{ id: string; trade: string }>;
    const d = await labourer(90_000);
    ok(await mark(p, '2026-04-07', d, 'P', tasks.find((t) => t.trade === 'painting')!.id));
    ok(await mark(p, '2026-04-08', d, 'P', null));
    await postedSheet(p, '2026-04-07', '2026-04-08');
    expect(await labourCostByTrade(w.db, p)).toEqual([
      { trade: 'painting', label: TRADE_LABEL.painting, paise: 90_000 },
      { trade: null, label: 'Not assigned', paise: 90_000 },
    ]);
  });
});
