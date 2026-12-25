import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 11, 1.5: a party without a GSTIN starts in the firm's own state, and can be changed. */
let w: BillWorld;
let itemId: string;
const today = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const order = (vendorId: string) =>
  go(w.accountant, 'POST', '/api/purchase-orders', { vendorId, projectId: w.projectId, poDate: today, lines: [{ itemId, qty: '10', ratePaise: 10_000, gstBps: 1800 }] });

beforeAll(async () => {
  w = await billWorld();
  itemId = ok(await go(w.accountant, 'POST', '/api/items', { code: 'FIC-STATE-CEM', name: 'Fictional state cement', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('party state default', () => {
  let vendorId: string;

  it('a new vendor without GSTIN has state 23', async () => {
    const v = ok(await go(w.accountant, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional Sand Supplier' }), 201);
    vendorId = v.id;
    expect(v.stateCode).toBe('23');
    const client = ok(await go(w.accountant, 'POST', '/api/parties', { type: 'client', name: 'Fictional Client Sharma' }), 201);
    expect(client.stateCode).toBe('23');
    const labour = ok(await go(w.accountant, 'POST', '/api/parties', { type: 'labour', name: 'Fictional Mason Ramu', dailyRatePaise: 80_000 }), 201);
    expect(labour.stateCode).toBeNull();
    // A GSTIN still sets the state from its first two digits.
    const registered = ok(await go(w.accountant, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional Pune Steel', gstin: '27AAAFP1234B1Z5' }), 201);
    expect(registered.stateCode).toBe('27');
    // A state given is kept.
    const given = ok(await go(w.accountant, 'POST', '/api/parties', { type: 'contractor', name: 'Fictional Raipur Contractor', stateCode: '22' }), 201);
    expect(given.stateCode).toBe('22');
  });

  it('follows the firm\'s own state', async () => {
    ok(await go(w.owner, 'PUT', '/api/settings/company.state_code', { value: '09' }));
    const v = ok(await go(w.accountant, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional Lucknow Bricks' }), 201);
    expect(v.stateCode).toBe('09');
    ok(await go(w.owner, 'PUT', '/api/settings/company.state_code', { value: '23' }));
  });

  it('an order with GST saves for him', async () => {
    const po = ok(await order(vendorId), 201);
    expect(po.cgstPaise).toBeGreaterThan(0);
    expect(po.igstPaise).toBe(0);
  });

  it('choosing state 27 makes the order inter-state', async () => {
    ok(await go(w.accountant, 'PATCH', `/api/parties/${vendorId}`, { stateCode: '27' }));
    const po = ok(await order(vendorId), 201);
    expect(po.igstPaise).toBeGreaterThan(0);
    expect(po.cgstPaise).toBe(0);
  });
});
