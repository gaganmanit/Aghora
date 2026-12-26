import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { STARTER_TRADE_RATES, TRADE_RATE_IMPORT_HEADER } from '@aghora/shared';
import { auditLog } from '../db/schema/documents.js';
import { tradeRates } from '../db/schema/sales.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** Pass 11, 2b.2: the starter trade list, and the list in and out by CSV. Fictional rates. */

let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const count = async () => (await w.db.select({ id: tradeRates.id }).from(tradeRates)).length;
const csv = (...lines: string[]) => [TRADE_RATE_IMPORT_HEADER.join(','), ...lines].join('\n') + '\n';

beforeAll(async () => {
  w = await voucherWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('the starter trade list and CSV (Pass 11, 2b.2)', () => {
  it('the starter list adds once, with no rates', async () => {
    const listed = ok(await go(w.accountant, 'GET', '/api/trade-rates/starter'));
    expect(listed.lines).toHaveLength(STARTER_TRADE_RATES.length);
    expect(listed.lines.every((l: { alreadyThere: boolean }) => !l.alreadyThere)).toBe(true);
    expect(ok(await go(w.owner, 'POST', '/api/trade-rates/starter', {}))).toEqual({ added: STARTER_TRADE_RATES.length });
    const rows = await w.db.select().from(tradeRates);
    expect(rows).toHaveLength(STARTER_TRADE_RATES.length);
    expect(rows.every((r) => r.costRatePaise === null && r.sellRatePaise === null && r.sac === '9954' && r.gstBps === null)).toBe(true);
    expect(ok(await go(w.accountant, 'POST', '/api/trade-rates/starter', {}))).toEqual({ added: 0 });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'trade_rates'), eq(auditLog.entityId, 'starter-list')));
    expect(audits).toHaveLength(1);
    expect(ok(await go(w.owner, 'GET', '/api/trade-rates/starter')).lines.every((l: { alreadyThere: boolean }) => l.alreadyThere)).toBe(true);
  });

  const five = csv(
    'Painting,Texture paint on front elevation,sq ft,32,48,9954,18',
    'flooring_tiling,Wooden laminate flooring,sqft,95,140,,18',
    'Waterproofing,Water tank inside coating,sq ft,22,35,,',
    'Electrical,Fan point wiring,cubit,,,,',
    'Plumbing,Rainwater pipe 4 inch,rft,90,130,,18',
  );

  it('a list of five with one bad unit: four new and one error by row', async () => {
    const preview = ok(await go(w.owner, 'POST', '/api/trade-rates/import/preview', { csv: five }));
    expect(preview.rows.map((r: { status: string }) => r.status)).toEqual(['new', 'new', 'new', 'error', 'new']);
    expect(preview.rows[3]).toMatchObject({ row: 4, status: 'error' });
    expect(preview.rows[3].message).toMatch(/Unit "cubit"/);
  });

  it('the list with errors adds nothing', async () => {
    const before = await count();
    const res = await go(w.owner, 'POST', '/api/trade-rates/import', { csv: five, requestId: randomUUID() });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('IMPORT_HAS_ERRORS');
    expect(await count()).toBe(before);
  });

  it('a retry returns the first result', async () => {
    const good = csv('Painting,Texture paint on front elevation,sq ft,32,48,9954,18', 'Plumbing,Rainwater pipe 4 inch,rft,90,130,,18', 'Painting,Plastic emulsion 2 coats on putty,sq ft,,,,');
    const requestId = randomUUID();
    const before = await count();
    const first = ok(await go(w.owner, 'POST', '/api/trade-rates/import', { csv: good, requestId }), 201);
    // The starter list already has "Plastic emulsion, 2 coats on putty" with a comma; this one has none, so it is new.
    expect(first).toMatchObject({ added: 3, skipped: 0 });
    expect(await count()).toBe(before + 3);
    const again = ok(await go(w.owner, 'POST', '/api/trade-rates/import', { csv: good, requestId }));
    expect(again).toMatchObject({ added: 3, replayed: true });
    expect(await count()).toBe(before + 3);
    const [texture] = await w.db.select().from(tradeRates).where(eq(tradeRates.description, 'Texture paint on front elevation'));
    expect(texture).toMatchObject({ trade: 'painting', unit: 'sqft', costRatePaise: 3200, sellRatePaise: 4800, gstBps: 1800 });
  });

  it('a changed list with the same id is refused', async () => {
    const requestId = randomUUID();
    ok(await go(w.owner, 'POST', '/api/trade-rates/import', { csv: csv('Demolition,Breaking RCC slab,cu m,,,,'), requestId }), 201);
    const res = await go(w.owner, 'POST', '/api/trade-rates/import', { csv: csv('Demolition,Breaking PCC floor,cu m,,,,'), requestId });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('IMPORT_REQUEST_CHANGED');
  });

  it('export then import adds nothing', async () => {
    const res = await go(w.accountant, 'GET', '/api/trade-rates/export');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.body.split('\r\n')[0]).toBe([...TRADE_RATE_IMPORT_HEADER, 'active'].join(','));
    expect(res.body).toContain('painting,Texture paint on front elevation,sqft,32.00,48.00,9954,18,true');
    const before = await count();
    const back = ok(await go(w.owner, 'POST', '/api/trade-rates/import', { csv: res.body, requestId: randomUUID() }), 201);
    expect(back.added).toBe(0);
    expect(back.rows.every((r: { status: string }) => r.status === 'already_there')).toBe(true);
    expect(await count()).toBe(before);
  });

  it('a manager cannot import or export', async () => {
    expect((await go(w.manager, 'POST', '/api/trade-rates/import/preview', { csv: five })).statusCode).toBe(403);
    expect((await go(w.manager, 'POST', '/api/trade-rates/import', { csv: five, requestId: randomUUID() })).statusCode).toBe(403);
    expect((await go(w.manager, 'GET', '/api/trade-rates/export')).statusCode).toBe(403);
    expect((await go(w.manager, 'POST', '/api/trade-rates/starter', {})).statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', '/api/trade-rates/starter')).statusCode).toBe(403);
  });
});
