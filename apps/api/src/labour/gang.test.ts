import { ERROR_MESSAGES } from '@aghora/shared';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { parties } from '../db/schema/masters.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/** Pass 11, 3.5 (research L1): a gang in one go, with rates. Names are fictional. */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

const gang = (n: number, prefix: string, phoneFrom: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `${prefix} Worker ${i + 1} (fictional)`, skill: i < 3 ? 'skilled' : 'unskilled', phone: `98${phoneFrom + i}`, dailyRatePaise: i < 3 ? 70_000 : 50_000 }));

describe('a gang in one go', () => {
  let w: BillWorld;
  beforeAll(async () => {
    w = await billWorld();
    await setSetting(w.db, 'labour.min_daily_wage', { asFrom: '2026-10-01', unskilled: 45_000, semi_skilled: 50_000, skilled: 60_000, highly_skilled: 70_000 });
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  const labour = (prefix: string) =>
    w.db.select().from(parties).where(and(eq(parties.type, 'labour'))).then((rows) => rows.filter((r) => r.name.startsWith(prefix)));

  it('fifteen in one grid save fifteen with rates', async () => {
    const res = ok(await call(w.app, w.accountant, 'POST', '/api/labourers/gang', { requestId: randomUUID(), rows: gang(15, 'Ramesh', 26010000) }), 201);
    expect(res.added).toBe(15);
    const saved = await labour('Ramesh');
    expect(saved).toHaveLength(15);
    expect(saved.every((p) => p.dailyRatePaise! > 0 && p.active)).toBe(true);
    // Nobody is left for "Rates to set".
    const toSet = ok(await call(w.app, w.accountant, 'GET', '/api/labourers/rate-to-set'));
    expect(toSet.filter((p: { name: string }) => p.name.startsWith('Ramesh'))).toHaveLength(0);
  });

  it('a rate under the minimum warns and saves', async () => {
    const rows = [{ name: 'Suresh Mason (fictional)', skill: 'skilled', phone: null, dailyRatePaise: 55_000 }];
    const res = ok(await call(w.app, w.accountant, 'POST', '/api/labourers/gang', { requestId: randomUUID(), rows }), 201);
    expect(res.added).toBe(1);
    expect(res.rows[0]).toMatchObject({ row: 1, status: 'new' });
    expect(res.rows[0].warning).toBe('Below the minimum for skilled (₹600).');
    expect(await labour('Suresh')).toHaveLength(1);
  });

  it('a retry saves nobody twice', async () => {
    const requestId = randomUUID();
    const rows = gang(15, 'Mahesh', 26020000);
    const first = ok(await call(w.app, w.accountant, 'POST', '/api/labourers/gang', { requestId, rows }), 201);
    const again = ok(await call(w.app, w.accountant, 'POST', '/api/labourers/gang', { requestId, rows }), 200);
    expect(again).toMatchObject({ added: first.added, replayed: true });
    expect(await labour('Mahesh')).toHaveLength(15);
    // The same names again, as a new list: each is a possible duplicate, added only when ticked.
    const next = ok(await call(w.app, w.accountant, 'POST', '/api/labourers/gang', { requestId: randomUUID(), rows: rows.slice(0, 2), createAnyway: [2] }), 201);
    expect(next.rows.map((r: { status: string }) => r.status)).toEqual(['possible_duplicate', 'possible_duplicate']);
    expect(next.added).toBe(1);
    expect(await labour('Mahesh')).toHaveLength(16);
  });

  it('a row without a rate is a mistake on its row, and nothing saves', async () => {
    const res = await call(w.app, w.accountant, 'POST', '/api/labourers/gang', {
      requestId: randomUUID(),
      rows: [{ name: 'Dinesh Helper (fictional)', skill: 'unskilled', dailyRatePaise: 50_000 }, { name: 'Naresh Helper (fictional)', skill: 'unskilled', dailyRatePaise: 0 }],
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('IMPORT_HAS_ERRORS');
    expect(res.json().details.rows[1]).toMatchObject({ row: 2, status: 'error' });
    // The grid shows it on row 2.
    expect(res.json().fields).toEqual({ 'rows.2': [ERROR_MESSAGES.LABOUR_GANG_RATE] });
    expect(await labour('Dinesh')).toHaveLength(0);
  });

  it('a supervisor cannot', async () => {
    const res = await call(w.app, w.supervisor, 'POST', '/api/labourers/gang', { requestId: randomUUID(), rows: gang(1, 'Kamlesh', 26030000) });
    expect(res.statusCode).toBe(403);
  });

  it('a CSV with a bad rate lists the row', async () => {
    const csv = ['name,skill,phone,daily_rate', 'Ganesh Bar Bender (fictional),skilled,9826011111,700', 'Lokesh Helper (fictional),Semi skilled,,abc'].join('\n');
    const preview = ok(await call(w.app, w.accountant, 'POST', '/api/labourers/import/preview', { csv }));
    expect(preview.rows.map((r: { row: number; status: string }) => [r.row, r.status])).toEqual([
      [1, 'new'],
      [2, 'error'],
    ]);
    expect(preview.rows[1].message).toMatch(/daily rate/i);
    const refused = await call(w.app, w.accountant, 'POST', '/api/labourers/import', { csv, requestId: randomUUID() });
    expect(refused.statusCode, refused.body).toBe(422);
    const fixed = csv.replace(',abc', ',480');
    const added = ok(await call(w.app, w.accountant, 'POST', '/api/labourers/import', { csv: fixed, requestId: randomUUID() }), 201);
    expect(added.added).toBe(2);
    const [lokesh] = await w.db.select().from(parties).where(and(eq(parties.name, 'Lokesh Helper (fictional)'), isNull(parties.phone)));
    expect(lokesh).toMatchObject({ skill: 'semi_skilled', dailyRatePaise: 48_000 });
  });

  it('review M-1: a gang list with +91 phones comes in', async () => {
    const csv = ['name,skill,phone,daily_rate', 'Mukesh Mason (fictional),skilled,+91 98260 22222,700', "Ramu Helper (fictional),unskilled,'+919826033333,450"].join('\n');
    const added = ok(await call(w.app, w.accountant, 'POST', '/api/labourers/import', { csv, requestId: randomUUID() }), 201);
    expect(added.added).toBe(2);
    const [mukesh] = await w.db.select().from(parties).where(eq(parties.name, 'Mukesh Mason (fictional)'));
    const [ramu] = await w.db.select().from(parties).where(eq(parties.name, 'Ramu Helper (fictional)'));
    expect([mukesh!.phone, ramu!.phone]).toEqual(['9826022222', '9826033333']);
  });
});
