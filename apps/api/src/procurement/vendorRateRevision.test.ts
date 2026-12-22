import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { vendorItems } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld, sequence = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
beforeAll(async () => { w = await billWorld(); }, 60_000);
afterAll(async () => { await w?.ctx.close(); });
async function rate() {
  const item = read(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'RATE-REV-' + ++sequence, name: 'Fictional rate revision item ' + sequence, category: 'material', uom: 'bag', gstBps: 1800 }), 201);
  return read(await call(w.app, w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId: item.id, ratePaise: 38000, gstBps: 1800, preferredRank: 1, validFrom: date }), 201);
}
const patch = (r: { id: string; updatedAt: string }, body: object, actor: Signed = w.accountant, revision: string | undefined = r.updatedAt) => w.app.inject({
  method: 'PATCH', url: '/api/vendor-items/' + r.id, headers: { authorization: 'Bearer ' + actor.token, ...(revision === undefined ? {} : { 'if-match': JSON.stringify(revision) }) }, payload: body,
});
const saved = async (id: string) => (await w.db.select().from(vendorItems).where(eq(vendorItems.id, id)))[0]!;
const audits = (id: string) => w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'vendor_items'), eq(auditLog.entityId, id)));

it('exposes the saved revision in both office rate lists and the vendor profile', async () => {
  const r = await rate();
  const list = read(await call(w.app, w.accountant, 'GET', '/api/vendor-items?vendorId=' + w.vendorId));
  const profile = read(await call(w.app, w.accountant, 'GET', '/api/vendors/' + w.vendorId));
  expect(list.find((x: { id: string }) => x.id === r.id)).toMatchObject({ updatedAt: r.updatedAt });
  expect(profile.items.find((x: { id: string }) => x.id === r.id)).toMatchObject({ updatedAt: r.updatedAt });
});

it('prevents a stale preference-only form from restoring a newer price, validity and inactive decision', async () => {
  const r = await rate();
  const future = new Date(Date.parse(date) + 7 * 86400000).toISOString().slice(0, 10);
  const current = read(await patch(r, { ratePaise: 41000, validFrom: future, active: false }));
  const history = await audits(r.id);
  const refused = read(await patch(r, { ratePaise: r.ratePaise, gstBps: r.gstBps, validFrom: r.validFrom, active: true, preferredRank: 3 }), 409);
  expect(refused.code).toBe('VENDOR_RATE_CHANGED');
  expect(await saved(r.id)).toMatchObject({ ratePaise: 41000, validFrom: future, active: false, preferredRank: 1 });
  expect((await saved(r.id)).updatedAt.toISOString()).toBe(current.updatedAt);
  expect(await audits(r.id)).toEqual(history);
});

it('allows only one competing update on a shared revision and audits only the winner', async () => {
  const r = await rate(), history = await audits(r.id);
  const responses = await Promise.all([patch(r, { ratePaise: 42000 }), patch(r, { preferredRank: 2 }, w.owner)]);
  expect(responses.map(x => x.statusCode).sort()).toEqual([200, 409]);
  expect(responses.find(x => x.statusCode === 409)!.json().code).toBe('VENDOR_RATE_CHANGED');
  const winner = responses.find(x => x.statusCode === 200)!.json();
  expect(await saved(r.id)).toMatchObject({ ratePaise: winner.ratePaise, preferredRank: winner.preferredRank });
  expect(await audits(r.id)).toHaveLength(history.length + 1);
});

it('advances the revision even when the saved timestamp is ahead of the process clock', async () => {
  const r = await rate(), future = new Date(Date.now() + 60000);
  await w.db.update(vendorItems).set({ updatedAt: future }).where(eq(vendorItems.id, r.id));
  const first = read(await patch(r, { preferredRank: 2 }, w.accountant, future.toISOString()));
  expect(Date.parse(first.updatedAt)).toBeGreaterThan(future.getTime());
  const second = read(await patch(r, { preferredRank: 3 }, w.accountant, first.updatedAt));
  expect(Date.parse(second.updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt));
});

it('preserves legacy headerless edits and rejects malformed conditional headers without an audit', async () => {
  const r = await rate();
  const legacy = read(await w.app.inject({ method: 'PATCH', url: '/api/vendor-items/' + r.id,
    headers: { authorization: 'Bearer ' + w.accountant.token }, payload: { preferredRank: 2 } }));
  expect(legacy.preferredRank).toBe(2);
  const history = await audits(r.id);
  for (const header of [legacy.updatedAt, '"not-a-date"', '*']) {
    read(await w.app.inject({ method: 'PATCH', url: '/api/vendor-items/' + r.id,
      headers: { authorization: 'Bearer ' + w.accountant.token, 'if-match': header }, payload: { preferredRank: 3 } }), 400);
  }
  expect(await audits(r.id)).toEqual(history);
});

it('rejects another operator and a site role before changing the rate', async () => {
  const r = await rate(), history = await audits(r.id);
  expect(read(await patch(r, { preferredRank: 2, expectedOperatorId: w.accountant.id }, w.owner), 409).code).toBe('VENDOR_RATE_OPERATOR_CHANGED');
  read(await patch(r, { preferredRank: 2 }, w.supervisor), 403);
  expect(await saved(r.id)).toMatchObject({ ratePaise: 38000, preferredRank: 1 });
  expect(await audits(r.id)).toEqual(history);
});
