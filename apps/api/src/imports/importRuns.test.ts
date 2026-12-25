import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { runImport } from './importRuns.js';

/** Pass 11, 1.6: a list comes in once per request id. */
let w: VoucherWorld;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const LIST = 'code,name,category,uom,hsn,gst_pct\r\nFIC-RUN1,Fictional run grout,material,kg,3824,18\r\nFIC-RUN2,Fictional run primer,material,litre,,18';
const count = async (table: 'items' | 'import_runs') => (await w.db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${table}`))).rows[0]!.n;

beforeAll(async () => {
  w = await voucherWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('import runs', () => {
  it('preview writes nothing', async () => {
    const [items, runs] = [await count('items'), await count('import_runs')];
    const r = ok(await call(w.app, w.accountant, 'POST', '/api/items/import/preview', { csv: LIST }));
    expect(r.rows.map((x: { status: string }) => x.status)).toEqual(['new', 'new']);
    expect([await count('items'), await count('import_runs')]).toEqual([items, runs]);
  });

  it('retry returns the first result', async () => {
    const requestId = randomUUID();
    const before = await count('items');
    const first = ok(await call(w.app, w.accountant, 'POST', '/api/items/import', { csv: LIST, requestId }), 201);
    expect(first.added).toBe(2);
    expect(await count('items')).toBe(before + 2);
    const again = ok(await call(w.app, w.accountant, 'POST', '/api/items/import', { csv: LIST, requestId }), 200);
    expect(again).toMatchObject({ added: 2, replayed: true });
    expect(await count('items')).toBe(before + 2);
    const run = (await w.db.execute<{ kind: string; rows_total: number; rows_added: number; rows_skipped: number }>(sql`select kind, rows_total, rows_added, rows_skipped from import_runs where request_id = ${requestId}`)).rows;
    expect(run).toEqual([{ kind: 'items', rows_total: 2, rows_added: 2, rows_skipped: 0 }]);
  });

  it('a changed list with the same id is refused', async () => {
    const requestId = randomUUID();
    ok(await call(w.app, w.accountant, 'POST', '/api/items/import', { csv: LIST.replace(/RUN/g, 'RUX'), requestId }), 201);
    const changed = ok(await call(w.app, w.accountant, 'POST', '/api/items/import', { csv: LIST.replace(/RUN/g, 'RUY'), requestId }), 409);
    expect(changed.code).toBe('IMPORT_REQUEST_CHANGED');
  });

  it('the same id from another person is their own run', async () => {
    const requestId = randomUUID();
    ok(await call(w.app, w.accountant, 'POST', '/api/items/import', { csv: LIST.replace(/RUN/g, 'RUZ'), requestId }), 201);
    const other = ok(await call(w.app, w.owner, 'POST', '/api/items/import', { csv: LIST.replace(/RUN/g, 'RUZ'), requestId }), 201);
    expect(other.added).toBe(0);
  });

  it('a request id is required', async () => {
    expect((await call(w.app, w.accountant, 'POST', '/api/items/import', { csv: LIST })).statusCode).toBe(400);
  });

  it('review M-9: one request id for two kinds at once gives 409, not 500', async () => {
    const requestId = randomUUID();
    const actor = { id: w.accountant.id, role: w.accountant.role };
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const result = { rows: [], added: 0, skipped: 0 };
    // The first run (items) holds its transaction open while the second (parties) starts.
    const first = w.db.transaction((tx) => runImport(tx, { kind: 'items', scope: null, requestId, fingerprint: 'a'.repeat(64), actor }, async () => { await held; return result; }));
    await new Promise((r) => setTimeout(r, 100));
    const second = w.db.transaction((tx) => runImport(tx, { kind: 'parties', scope: null, requestId, fingerprint: 'b'.repeat(64), actor }, async () => result));
    await new Promise((r) => setTimeout(r, 100));
    release();
    await expect(first).resolves.toMatchObject({ added: 0 });
    await expect(second).rejects.toMatchObject({ code: 'IMPORT_REQUEST_CHANGED', status: 409 });
  });
});
