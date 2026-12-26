import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let itemId: string;
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const read = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

async function po(poDate: string, ratePaise: number, approve = true) {
  let row = read(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate, lines: [{ itemId, qty: '50', ratePaise, gstBps: 1800 }] }), 201);
  if (!approve) return row;
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    row = read(await go(actor, 'POST', `/api/purchase-orders/${row.id}/${action}`, {}));
  }
  return row;
}

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  itemId = read(await go(w.accountant, 'POST', '/api/items', { code: 'HIST-CEM', name: 'Fictional cement for history', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId, ratePaise: 37_000, gstBps: 1800, preferredRank: 1, validFrom: '2026-11-01' }), 201);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('what we last paid for an item', () => {
  it('newest first', async () => {
    const first = await po('2026-12-01', 37_000);
    const second = await po('2026-12-12', 38_000);
    await po('2026-12-15', 99_000, false); // a draft is not an order yet
    const cancelled = await po('2026-12-14', 50_000);
    read(await go(w.owner, 'POST', `/api/purchase-orders/${cancelled.id}/cancel`, { comment: 'Fictional wrong supplier' }));
    const res = read(await go(w.accountant, 'GET', `/api/items/${itemId}/purchase-history?limit=10`));
    expect(res.rows.map((r: { poId: string }) => r.poId)).toEqual([second.id, first.id]);
    expect(res.rows[0]).toEqual({ poId: second.id, poNo: second.docNo, date: '2026-12-12', vendorName: 'Shree Cement', projectCode: 'P-1', qty: '50.000', ratePaise: 38_000 });
    const one = read(await go(w.manager, 'GET', `/api/items/${itemId}/purchase-history?limit=1`));
    expect(one.rows).toHaveLength(1);
  });

  it('supervisor 403', async () => {
    const res = await go(w.supervisor, 'GET', `/api/items/${itemId}/purchase-history`);
    expect(res.statusCode).toBe(403);
  });
});
