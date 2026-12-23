import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/**
 * Review M-5: site cash is added up for the day, not only checked entry by entry. Kharchi to one
 * labourer in a day, and spends to one head at one site in a day, above ₹10,000 warn the office.
 */
let w: BillWorld;
let labourer: string;
let diesel: string;
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const entry = async (body: Record<string, unknown>) => ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-12-10', ...body }), 201).id as string;

beforeAll(async () => {
  w = await billWorld();
  diesel = (await systemAccount(w.db, '5500')).id;
  const [b] = await w.db.insert(parties).values({ type: 'labour', name: 'Kallu (fictional labourer)' }).returning({ id: parties.id });
  labourer = b!.id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('site cash added up for the day', () => {
  it('two kharchi payments to one labourer in a day: the office sees the day total', async () => {
    await entry({ kind: 'kharchi', labourPartyId: labourer, amountPaise: 600_000 });
    const second = await entry({ kind: 'kharchi', labourPartyId: labourer, amountPaise: 500_000 });
    const office = ok(await go(w.manager, 'GET', `/api/site-cash/${second}`));
    expect(office.cashDay).toEqual({ totalPaise: 1_100_000, entries: 2 });
    // The supervisor's reply carries no day total.
    expect(ok(await go(w.supervisor, 'GET', `/api/site-cash/${second}`)).cashDay).toBeUndefined();
  });

  it('two ₹9,000 spends to one head at the site in a day add up', async () => {
    await entry({ kind: 'spend', accountId: diesel, amountPaise: 900_000, date: '2026-12-11' });
    const second = await entry({ kind: 'spend', accountId: diesel, amountPaise: 900_000, date: '2026-12-11' });
    expect(ok(await go(w.manager, 'GET', `/api/site-cash/${second}`)).cashDay).toEqual({ totalPaise: 1_800_000, entries: 2 });
  });

  it('one entry alone is its own day total', async () => {
    const one = await entry({ kind: 'spend', accountId: diesel, amountPaise: 300_000, date: '2026-12-12' });
    expect(ok(await go(w.manager, 'GET', `/api/site-cash/${one}`)).cashDay).toEqual({ totalPaise: 300_000, entries: 1 });
  });
});
