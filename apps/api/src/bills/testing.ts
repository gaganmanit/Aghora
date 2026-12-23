import { expect } from 'vitest';
import { attachReceipt, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';

/** Test helpers for bills (Pass 8). Imported by tests only. */
const steps = [['submit', 'accountant'], ['verify', 'manager'], ['approve', 'owner']] as const;

/**
 * A posted purchase bill of `paise` (taxable) with no TDS, on the world's project unless another
 * is given; no GST unless `gstBps` is (Pass 8, 1.5).
 */
export async function postedBill(world: BillWorld, partyId: string, billNo: string, billDate: string, paise: number, projectId = world.projectId, gstBps = 0) {
  const b = await call(world.app, world.accountant, 'POST', '/api/purchase-bills', {
    partyId, billNo, billDate, projectId, placeOfSupply: '23',
    lines: [{ description: 'Cement', accountId: world.A['5100'], qty: '1', unit: 'lot', ratePaise: paise, gstBps }],
  });
  expect(b.statusCode, b.body).toBe(201);
  const id = b.json().id as string;
  expect((await upload(world.app, world.accountant, { docType: 'purchase_bill', docId: id }, { filename: 'b.jpg', content: SAMPLE.jpeg })).statusCode).toBe(201);
  for (const [a, u] of steps) {
    const r = await call(world.app, world[u], 'POST', `/api/purchase-bills/${id}/${a}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
  return id;
}


/** A posted payment of `paise` to a supplier or contractor (Dr 2110 the party, Cr cash), dated `date`. */
export async function postedPayment(world: BillWorld, partyId: string, date: string, paise: number, extra: { projectId?: string; cashAccountId?: string } = {}) {
  const v = await call(world.app, world.accountant, 'POST', '/api/vouchers', {
    type: 'payment', date, narration: 'On account',
    lines: [
      { accountId: world.A['2110'], partyId, ...(extra.projectId ? { projectId: extra.projectId } : {}), debitPaise: paise },
      { accountId: extra.cashAccountId ?? world.A['1110'], creditPaise: paise },
    ],
  });
  expect(v.statusCode, v.body).toBe(201);
  const id = v.json().id as string;
  await attachReceipt(world, id);
  for (const [a, u] of steps) {
    const r = await call(world.app, world[u], 'POST', `/api/vouchers/${id}/${a}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
  return id;
}
