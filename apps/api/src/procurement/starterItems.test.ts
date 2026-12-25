import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { STARTER_ITEMS } from './items.js';

/** Pass 11, 1.4: the starter item list loads from the screen, once. */
let w: VoucherWorld;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};

beforeAll(async () => {
  w = await voucherWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('starter items', () => {
  it('lists the starter items, none there yet', async () => {
    const r = ok(await call(w.app, w.accountant, 'GET', '/api/items/starter'));
    expect(r.items).toHaveLength(STARTER_ITEMS.length);
    expect(r.items[0]).toMatchObject({ code: STARTER_ITEMS[0]!.code, name: STARTER_ITEMS[0]!.name, uom: STARTER_ITEMS[0]!.uom, gstBps: STARTER_ITEMS[0]!.gstBps, alreadyThere: false });
  });

  it('adds the starter items once', async () => {
    const first = ok(await call(w.app, w.owner, 'POST', '/api/items/starter', {}));
    expect(first.added).toBe(STARTER_ITEMS.length);
    const second = ok(await call(w.app, w.accountant, 'POST', '/api/items/starter', {}));
    expect(second.added).toBe(0);
    const listed = ok(await call(w.app, w.accountant, 'GET', '/api/items/starter'));
    expect(listed.items.every((i: { alreadyThere: boolean }) => i.alreadyThere)).toBe(true);
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'items'), eq(auditLog.entityId, 'starter-list')));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ added: STARTER_ITEMS.length });
  });

  it('a manager cannot', async () => {
    expect((await call(w.app, w.manager, 'POST', '/api/items/starter', {})).statusCode).toBe(403);
    expect((await call(w.app, w.manager, 'GET', '/api/items/starter')).statusCode).toBe(403);
  });

  it('a supervisor cannot', async () => {
    expect((await call(w.app, w.supervisor, 'POST', '/api/items/starter', {})).statusCode).toBe(403);
  });
});
