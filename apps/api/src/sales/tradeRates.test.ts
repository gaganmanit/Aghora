import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** Pass 11, 2b.1: the trade rate list, our cost and our selling rate per trade. Fictional rates. */

let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const list = async (user: Signed = w.accountant) => ok(await go(user, 'GET', '/api/trade-rates')) as Array<Record<string, any>>;
const painting = { trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', costRatePaise: 1800, sellRatePaise: 2800, sac: '9954', gstBps: 1800 };

beforeAll(async () => {
  w = await voucherWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('the trade rate list (Pass 11, 2b.1)', () => {
  let id: string;

  it('the owner adds painting at cost ₹18 and selling ₹28 per sq ft', async () => {
    const made = ok(await go(w.owner, 'POST', '/api/trade-rates', painting), 201);
    id = made.id;
    expect(made).toMatchObject({ ...painting, active: true, marginBps: 3571 });
    const row = (await list()).find((r) => r.id === id)!;
    expect(row).toMatchObject({ trade: 'painting', unit: 'sqft', costRatePaise: 1800, sellRatePaise: 2800, marginBps: 3571 });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'trade_rates'), eq(auditLog.entityId, id)));
    expect(audits.map((a) => a.action)).toEqual(['create']);
  });

  it('the accountant edits the selling rate, audited with before and after', async () => {
    const before = (await list()).find((r) => r.id === id)!;
    const edited = ok(await go(w.accountant, 'PATCH', `/api/trade-rates/${id}`, { sellRatePaise: 3000, expectedUpdatedAt: before.updatedAt }));
    expect(edited).toMatchObject({ sellRatePaise: 3000, costRatePaise: 1800, marginBps: 4000 });
    const [audit] = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'trade_rates'), eq(auditLog.entityId, id), eq(auditLog.action, 'update')));
    expect((audit!.before as { sellRatePaise: number }).sellRatePaise).toBe(2800);
    expect((audit!.after as { sellRatePaise: number }).sellRatePaise).toBe(3000);
  });

  it('the same line twice is refused', async () => {
    const res = await go(w.owner, 'POST', '/api/trade-rates', { ...painting, description: ' plastic emulsion, 2 coats ON PUTTY ' });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('TRADE_RATE_EXISTS');
    // Another unit is another line.
    ok(await go(w.owner, 'POST', '/api/trade-rates', { ...painting, unit: 'sqm', sellRatePaise: 30000 }), 201);
  });

  it('a stale edit is refused', async () => {
    const res = await go(w.owner, 'PATCH', `/api/trade-rates/${id}`, { sellRatePaise: 3200, expectedUpdatedAt: '2026-01-01T00:00:00.000Z' });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('TRADE_RATE_CHANGED');
    expect((await list()).find((r) => r.id === id)!.sellRatePaise).toBe(3000);
  });

  it('a manager reads but cannot edit', async () => {
    expect((await list(w.manager)).some((r) => r.id === id)).toBe(true);
    expect((await go(w.manager, 'POST', '/api/trade-rates', { ...painting, description: 'Enamel on grills' })).statusCode).toBe(403);
    expect((await go(w.manager, 'PATCH', `/api/trade-rates/${id}`, { active: false })).statusCode).toBe(403);
  });

  it('a supervisor cannot read', async () => {
    expect((await go(w.supervisor, 'GET', '/api/trade-rates')).statusCode).toBe(403);
  });

  it('selling below cost saves', async () => {
    const made = ok(await go(w.owner, 'POST', '/api/trade-rates', { trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', costRatePaise: 600000, sellRatePaise: 550000 }), 201);
    expect(made.marginBps).toBeLessThan(0);
  });

  it('a line made inactive stays on the list for the record', async () => {
    const before = (await list()).find((r) => r.id === id)!;
    ok(await go(w.owner, 'PATCH', `/api/trade-rates/${id}`, { active: false, expectedUpdatedAt: before.updatedAt }));
    expect((await list()).find((r) => r.id === id)!.active).toBe(false);
    expect((ok(await go(w.owner, 'GET', '/api/trade-rates?active=true')) as Array<{ id: string }>).some((r) => r.id === id)).toBe(false);
  });
});
