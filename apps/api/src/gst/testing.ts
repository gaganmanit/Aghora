import { expect } from 'vitest';
import { call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';

/** GST test helpers (Pass 10, Group 1). Imported by tests only. */
const steps = [['accountant', 'submit'], ['manager', 'verify'], ['owner', 'approve']] as const;

/** A posted bill from the MP contractor: one line of `taxablePaise` at `gstBps`. */
export async function inputBill(world: BillWorld, billNo: string, billDate: string, taxablePaise: number, gstBps: number) {
  const b = await call(world.app, world.accountant, 'POST', '/api/purchase-bills', {
    partyId: world.contractorId, billNo, billDate, projectId: world.projectId, placeOfSupply: '23',
    lines: [{ description: 'Material', hsnSac: '2523', accountId: world.A['5100'], qty: '1', unit: 'lot', ratePaise: taxablePaise, gstBps }],
  });
  expect(b.statusCode, b.body).toBe(201);
  const id = b.json().id as string;
  expect((await upload(world.app, world.accountant, { docType: 'purchase_bill', docId: id }, { filename: 'b.jpg', content: SAMPLE.jpeg })).statusCode).toBe(201);
  for (const [u, a] of steps) {
    const r = await call(world.app, world[u], 'POST', `/api/purchase-bills/${id}/${a}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
  return id;
}

/** A posted tax invoice to the GST-registered client in MP. */
export async function outputInvoice(world: BillWorld, invoiceDate: string, taxablePaise: number, gstBps: number) {
  const i = await call(world.app, world.accountant, 'POST', '/api/sales-invoices', {
    partyId: world.gstClientId, projectId: world.projectId, invoiceDate, placeOfSupply: '23',
    lines: [{ description: 'RCC work', sac: '995411', taxablePaise, gstBps }],
  });
  expect(i.statusCode, i.body).toBe(201);
  const id = i.json().id as string;
  for (const [u, a] of steps) {
    const r = await call(world.app, world[u], 'POST', `/api/sales-invoices/${id}/${a}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
  return id;
}

