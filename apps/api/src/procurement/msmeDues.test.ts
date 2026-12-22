import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { msmeDueDate } from '@aghora/shared';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';
import { msmeDues } from '../reports/msmeDues.js';

let w: BillWorld;
let micro: string;
let medium: string;

async function party(body: Record<string, unknown>) {
  const res = await call(w.app, w.accountant, 'POST', '/api/parties', { type: 'vendor', stateCode: '23', ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function postedBill(partyId: string, billNo: string, billDate: string) {
  const res = await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
    partyId, billNo, billDate, projectId: w.projectId, placeOfSupply: '23', openGrnNote: 'Direct purchase',
    lines: [{ description: 'Cement', accountId: w.A['5100'], qty: '10', unit: 'bag', ratePaise: 40_000, gstBps: 0 }],
  });
  expect(res.statusCode, res.body).toBe(201);
  const id: string = res.json().id;
  const up = await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: id }, { filename: 'b.jpg', content: SAMPLE.jpeg });
  expect(up.statusCode, up.body).toBe(201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const step = await call(w.app, user, 'POST', `/api/purchase-bills/${id}/${action}`);
    expect(step.statusCode, step.body).toBe(200);
  }
  return id;
}

beforeAll(async () => {
  w = await billWorld();
  micro = (await party({ name: 'Gupta Cement Agency', msmeType: 'micro', udyamNo: 'UDYAM-MP-12-0012345', creditDays: 60 })).id;
  medium = (await party({ name: 'Bhopal Steel Mills', msmeType: 'medium', udyamNo: 'UDYAM-MP-12-0099999' })).id;
  await postedBill(micro, 'G-1', '2026-11-01');
  await postedBill(medium, 'B-1', '2026-11-01');
});
afterAll(async () => {
  await w.ctx.close();
});

describe('MSME due date', () => {
  it('agreed credit capped at 45 days', () => {
    expect(msmeDueDate('2026-11-01', 60)).toBe('2026-12-16');
    expect(msmeDueDate('2026-11-01', 30)).toBe('2026-12-01');
  });

  it('no agreed credit means 15 days', () => {
    expect(msmeDueDate('2026-11-01', null)).toBe('2026-11-16');
  });
});

describe('MSME bills due', () => {
  it('medium supplier not listed', async () => {
    const r = await msmeDues(w.db, '2026-12-10');
    expect(r.bills.map((b) => b.partyId)).toEqual([micro]);
    expect(r.bills[0]).toMatchObject({ partyName: 'Gupta Cement Agency', msmeType: 'micro', billNo: 'G-1', dueDate: '2026-12-16', daysLeft: 6, status: 'Due', outstandingPaise: 400_000 });
    expect(r.mediumSuppliers).toEqual([{ partyId: medium, name: 'Bhopal Steel Mills' }]);
    expect(r.note).toBe('Section 43B(h) covers micro and small suppliers. CA to confirm.');
  });

  it('a bill past its date is late', async () => {
    const r = await msmeDues(w.db, '2026-12-17');
    expect(r.bills[0]).toMatchObject({ daysLeft: -1, status: 'Late' });
  });

  it('route lists the bills for the office only', async () => {
    const res = await call(w.app, w.accountant, 'GET', '/api/reports/msme-dues');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().bills).toHaveLength(1);
    expect((await call(w.app, w.supervisor, 'GET', '/api/reports/msme-dues')).statusCode).toBe(403);
  });
});

describe('Udyam number', () => {
  it('bad Udyam number refused', async () => {
    const res = await call(w.app, w.accountant, 'POST', '/api/parties', { type: 'vendor', name: 'Bad Udyam', udyamNo: 'UDYAM-MP-1-123' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'VALIDATION' });
    expect(res.json().fields.udyamNo).toBeDefined();
  });

  it('a lower-case Udyam number is stored in capitals and can be changed', async () => {
    const created = await party({ name: 'Sahu Sand Supply', msmeType: 'small', udyamNo: 'udyam-mp-12-0000001' });
    expect(created.udyamNo).toBe('UDYAM-MP-12-0000001');
    const patched = await call(w.app, w.accountant, 'PATCH', `/api/parties/${created.id}`, { msmeType: 'micro' });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json()).toMatchObject({ msmeType: 'micro', udyamNo: 'UDYAM-MP-12-0000001' });
  });
});
