import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/** Pass 12, 4.1 (research V1): contractors by trade, and their rate beside our cost. Fictional names and rates. */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

const keysDeep = (v: unknown): string[] =>
  Array.isArray(v) ? v.flatMap(keysDeep) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keysDeep(x)]) : [];

describe('contractors by trade', () => {
  let w: BillWorld;
  let anil: string;
  let babu: string;
  let chhotu: string;
  beforeAll(async () => {
    w = await billWorld();
    const make = async (name: string, pan: string, profile: Record<string, unknown>) =>
      ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name, pan, profile: { model: 'labour_only', ...profile } }), 201).id as string;
    // Anil names Painting on his profile; Babu does not, but his card has a painting item; Chhotu does brickwork only.
    anil = await make('Anil Painting Labour (fictional)', 'AAAPA1111A', { tradeKeys: ['painting'] });
    babu = await make('Babu Finishing Works (fictional)', 'AAAPB2222B', { trades: 'Masonry, Plaster' });
    chhotu = await make('Chhotu Brick Labour (fictional)', 'AAAPC3333C', { tradeKeys: ['brickwork'] });
    const card = (contractorId: string, items: unknown[]) => call(w.app, w.accountant, 'POST', '/api/rate-cards', { contractorId, title: 'Rates (fictional)', validFrom: '2026-11-01', items });
    ok(await card(anil, [{ description: 'Emulsion two coats', uom: 'sqft', measureType: 'area', ratePaise: 1_200, gstBps: 0, trade: 'painting' }]), 201);
    ok(await card(babu, [
      { description: 'Emulsion two coats on putty', uom: 'sqft', measureType: 'area', ratePaise: 1_800, gstBps: 0, trade: 'painting' },
      { description: 'Internal plaster', uom: 'sqft', measureType: 'area', ratePaise: 1_500, gstBps: 0, trade: 'plaster' },
    ]), 201);
    ok(await card(chhotu, [{ description: 'Brickwork 9 inch', uom: 'cum', measureType: 'volume', ratePaise: 250_000, gstBps: 0, trade: 'brickwork' }]), 201);
    // Our cost: two painting lines measured by area (₹12 and ₹15), one by count that does not compare.
    for (const l of [
      { trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', costRatePaise: 1_200, sellRatePaise: 2_500 },
      { trade: 'painting', description: 'Exterior emulsion, 2 coats', unit: 'sqft', costRatePaise: 1_500, sellRatePaise: 3_000 },
      { trade: 'painting', description: 'Painting a door', unit: 'nos', costRatePaise: 40_000, sellRatePaise: 60_000 },
    ]) ok(await call(w.app, w.owner, 'POST', '/api/trade-rates', l), 201);
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('filtering by Painting lists two contractors with their rates', async () => {
    const rows = ok(await call(w.app, w.manager, 'GET', '/api/contractors?trade=painting'));
    expect(rows.map((r: { id: string }) => r.id).sort()).toEqual([anil, babu].sort());
    const babuRow = rows.find((r: { id: string }) => r.id === babu);
    expect(babuRow.tradeItems).toEqual([expect.objectContaining({ description: 'Emulsion two coats on putty', uom: 'sqft', measureType: 'area', ratePaise: 1_800 })]);
    expect(rows.find((r: { id: string }) => r.id === chhotu)).toBeUndefined();
  });

  it('a rate above our cost is marked for the manager', async () => {
    const rows = ok(await call(w.app, w.manager, 'GET', '/api/contractors?trade=painting'));
    const item = (id: string) => rows.find((r: { id: string }) => r.id === id).tradeItems[0];
    expect(item(babu)).toMatchObject({ ourCostLowPaise: 1_200, ourCostHighPaise: 1_500, aboveCost: true });
    expect(item(anil)).toMatchObject({ ourCostLowPaise: 1_200, ourCostHighPaise: 1_500, aboveCost: false });
  });

  it("the accountant's body has no cost and no flag", async () => {
    const res = await call(w.app, w.accountant, 'GET', '/api/contractors?trade=painting');
    const rows = ok(res);
    expect(rows).toHaveLength(2);
    expect(keysDeep(rows).filter((k) => /cost/i.test(k))).toEqual([]);
  });

  it('a supervisor cannot filter by trade', async () => {
    expect((await call(w.app, w.supervisor, 'GET', '/api/contractors?trade=painting')).statusCode).toBe(403);
  });

  it('a trade not on the list is refused', async () => {
    expect((await call(w.app, w.manager, 'GET', '/api/contractors?trade=masonry')).statusCode).toBe(400);
    expect((await call(w.app, w.accountant, 'PUT', `/api/contractors/${chhotu}/profile`, { model: 'labour_only', tradeKeys: ['masonry'] })).statusCode).toBe(400);
    const card = await call(w.app, w.accountant, 'POST', '/api/rate-cards', { contractorId: chhotu, title: 'Bad', validFrom: '2026-11-01', items: [{ description: 'Masonry', uom: 'cum', measureType: 'volume', ratePaise: 100, gstBps: 0, trade: 'masonry' }] });
    expect(card.statusCode).toBe(400);
  });

  it('the typed trades text is kept', async () => {
    const saved = ok(await call(w.app, w.accountant, 'PUT', `/api/contractors/${babu}/profile`, { model: 'labour_only', trades: 'Masonry, Plaster', tradeKeys: ['plaster', 'painting'] }));
    expect(saved.profile).toMatchObject({ trades: 'Masonry, Plaster', tradeKeys: ['plaster', 'painting'] });
    // A profile saved without tradeKeys keeps the trades already picked.
    const again = ok(await call(w.app, w.accountant, 'PUT', `/api/contractors/${babu}/profile`, { model: 'labour_only', trades: 'Masonry, Plaster' }));
    expect(again.profile.tradeKeys).toEqual(['plaster', 'painting']);
    const list = ok(await call(w.app, w.accountant, 'GET', '/api/contractors'));
    expect(list.find((r: { id: string }) => r.id === babu)).toMatchObject({ trades: 'Masonry, Plaster', tradeKeys: ['plaster', 'painting'] });
  });

  it('a rate card copy keeps each item\'s trade', async () => {
    const detail = ok(await call(w.app, w.accountant, 'GET', `/api/contractors/${babu}`));
    expect(detail.rateCards[0].items.map((i: { trade: string }) => i.trade)).toEqual(['painting', 'plaster']);
  });
});
