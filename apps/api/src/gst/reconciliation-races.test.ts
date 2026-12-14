import { afterEach, beforeEach, expect, it } from 'vitest';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
beforeEach(async () => { w = await billWorld(); });
afterEach(async () => { await w.ctx.close(); });

const invoice = (inum: string) => ({
  inum, dt: '22-11-2026', val: 1180, pos: '23', itcavl: 'Y', items: [{ txval: 1000, cgst: 90, sgst: 90 }],
});
const publish = (num: string, copies = 1) => call(w.app, w.accountant, 'POST', '/api/gst/gstr2b/import', {
  content: JSON.stringify({ data: { gstin: '23AAAFA1234B1Z9', rtnprd: '112026', docdata: {
    b2b: [{ ctin: '23ABCDE1234F1Z5', inv: Array.from({ length: copies }, () => invoice(num)) }],
  } } }),
});
const list = async () => {
  const result = await call(w.app, w.owner, 'GET', '/api/gst/reconciliation?period=2026-11');
  expect(result.statusCode, result.body).toBe(200);
  return result.json().items as Array<{ id: string; invoiceNo: string; resolution: string; revision: string; note: string | null }>;
};
const resolve = (id: string, revision?: string, note = 'Reviewed the receipt') => w.app.inject({
  method: 'POST', url: '/api/gst/reconciliation/' + id + '/resolve',
  headers: { authorization: 'Bearer ' + w.owner.token, ...(revision ? { 'if-match': revision } : {}) },
  payload: { resolution: 'accepted', note },
});

it('rejects a competing decision, including an older client, without replacing the saved note', async () => {
  expect((await publish('MULTI-1')).statusCode).toBe(201);
  const [item] = await list();
  expect(item!.revision).toMatch(/^[a-f0-9]{64}$/);
  const token = JSON.stringify(item!.revision);
  expect((await resolve(item!.id, 'broken')).statusCode).toBe(400);
  const attempts = await Promise.all(['First check', 'Second check'].map(note => resolve(item!.id, token, note)));
  expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 409]);
  const winner = attempts.find(r => r.statusCode === 200)!.json().note;
  expect(attempts.find(r => r.statusCode === 409)!.json().code).toBe('RECON_STALE');
  expect((await resolve(item!.id, undefined, 'Old tab')).statusCode).toBe(409);
  const [saved] = await list();
  expect(saved!.revision).not.toBe(item!.revision);
  expect(saved).toMatchObject({ note: winner, resolution: 'accepted' });
});

it('keeps only one active import after overlapping imports and rebuilds a consistent set of bills', async () => {
  const results = await Promise.all(['PAR-1', 'PAR-2', 'PAR-3'].map(no => publish(no)));
  expect(results.map(r => r.statusCode)).toEqual([201, 201, 201]);
  const res = await call(w.app, w.owner, 'GET', '/api/gst/gstr2b/imports');
  const active = res.json().filter((r: { replacedAt: string | null }) => !r.replacedAt);
  expect(active).toHaveLength(1);
  const rows = await list();
  expect(rows).toHaveLength(1);
  const run = await Promise.all([1, 2, 3].map(() => call(w.app, w.owner, 'POST', '/api/gst/reconcile', { period: '2026-11' })));
  expect(run.map(r => r.statusCode)).toEqual([200, 200, 200]);
  expect(await list()).toEqual(rows);
});

it('rejects a repeated invoice in the same portal file before it can duplicate credit or overwrite a decision', async () => {
  expect((await publish('DUPE-1')).statusCode).toBe(201);
  const [original] = await list();
  expect((await resolve(original!.id)).statusCode).toBe(200);
  const result = await publish('DUPE-1', 2);
  expect(result.statusCode, result.body).toBe(422);
  expect(result.json().code).toBe('GSTR2B_DUPLICATE');
  const rows = await list();
  expect(rows).toMatchObject([{ id: original!.id, resolution: 'accepted', note: 'Reviewed the receipt' }]);
  const res = await call(w.app, w.owner, 'GET', '/api/gst/gstr2b/imports');
  expect(res.json()).toHaveLength(1);
});

it('distinguishes invoice references that collapse to the same matching key during reimport', async () => {
  const two = () => call(w.app, w.accountant, 'POST', '/api/gst/gstr2b/import', {
    content: JSON.stringify({ data: { gstin: '23AAAFA1234B1Z9', rtnprd: '112026', docdata: {
      b2b: [{ ctin: '23ABCDE1234F1Z5', inv: [invoice('A/B-1'), invoice('AB/1')] }],
    } } }),
  });
  expect((await two()).statusCode).toBe(201);
  const [a, b] = await list();
  expect((await resolve(a!.id)).statusCode).toBe(200);
  expect((await two()).statusCode).toBe(201);
  expect(await list()).toMatchObject([
    { id: a!.id, invoiceNo: a!.invoiceNo, resolution: 'accepted' },
    { id: b!.id, invoiceNo: b!.invoiceNo, resolution: 'open' },
  ]);
});

it('retires a previously open review when a decision is reopened, including for clients without revisions', async () => {
  expect((await publish('REOPEN-1')).statusCode).toBe(201);
  const [old] = await list();
  const token = JSON.stringify(old!.revision);
  expect((await resolve(old!.id, token)).statusCode).toBe(200);
  const reopen = await call(w.app, w.accountant, 'POST', '/api/gst/reconciliation/' + old!.id + '/resolve', { resolution: 'open' });
  expect(reopen.statusCode).toBe(200);
  expect([404, 409]).toContain((await resolve(old!.id, token)).statusCode);
  expect([404, 409]).toContain((await resolve(old!.id)).statusCode);
  const [fresh] = await list();
  expect(fresh!.revision).not.toBe(old!.revision);
  expect(fresh).toMatchObject({ resolution: 'open', note: null });
  expect((await resolve(fresh!.id, JSON.stringify(fresh!.revision))).statusCode).toBe(200);
});
