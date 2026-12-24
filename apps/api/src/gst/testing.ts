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


/** Submits, verifies and approves a voucher. */
export async function postVoucher(world: BillWorld, id: string) {
  for (const [u, a] of steps) {
    const r = await call(world.app, world[u], 'POST', `/api/vouchers/${id}/${a}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
}

/** A posted client receipt into cash, credited to 2160 Client Advances for `partyId`. */
export async function clientReceipt(world: BillWorld, date: string, paise: number, partyId = world.gstClientId) {
  const advances = (await call(world.app, world.accountant, 'GET', '/api/accounts')).json().find((a: { code: string }) => a.code === '2160').id as string;
  const v = await call(world.app, world.accountant, 'POST', '/api/vouchers', {
    type: 'receipt', date, narration: 'Client advance', projectId: world.projectId,
    lines: [{ accountId: world.A['1110'], debitPaise: paise }, { accountId: advances, partyId, creditPaise: paise }],
  });
  expect(v.statusCode, v.body).toBe(201);
  const id = v.json().id as string;
  const file = await upload(world.app, world.accountant, { docType: 'voucher', docId: id }, { filename: 'r.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  expect(file.statusCode, file.body).toBe(201);
  await postVoucher(world, id);
  return id;
}

/** Marks a receipt as an advance at 18% and posts its GST voucher. */
export async function markedAdvance(world: BillWorld, voucherId: string, partyId = world.gstClientId) {
  const r = await call(world.app, world.accountant, 'POST', '/api/gst/advances', { voucherId, partyId, gstBps: 1800 });
  expect(r.statusCode, r.body).toBe(201);
  const adv = r.json() as { id: string; taxVoucherId: string };
  await postVoucher(world, adv.taxVoucherId);
  return adv;
}

/** Sets part of an advance off against an invoice and posts the set-off voucher. */
export async function adjustedAdvance(world: BillWorld, advanceId: string, salesInvoiceId: string, taxablePaise: number, date: string) {
  const r = await call(world.app, world.accountant, 'POST', `/api/gst/advances/${advanceId}/adjust`, { salesInvoiceId, taxablePaise, date });
  expect(r.statusCode, r.body).toBe(201);
  await postVoucher(world, r.json().voucherId);
}
