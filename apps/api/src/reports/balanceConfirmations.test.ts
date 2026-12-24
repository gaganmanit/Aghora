import { ERROR_MESSAGES } from '@aghora/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { postedBill, postedPayment } from '../bills/testing.js';
import { parties } from '../db/schema/masters.js';
import { clientReceipt, outputInvoice } from '../gst/testing.js';
import { billWorld, call, multipart, SAMPLE, type BillWorld } from '../test/fixtures.js';

// Pass 10, 1.8 (research V1): balance confirmations as on 31 March.
let w: BillWorld;
let replyId: string;
const AS_OF = '2027-03-31';
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
type Row = { partyId: string; type: string; balancePaise: number; retentionPaise: number; state: string; confirmation: { balancePaise: number; status: string } | null; booksPaise?: number };
const list = async () => ok(await call(w.app, w.accountant, 'GET', `/api/reports/balance-confirmations?asOf=${AS_OF}`)) as { rows: Row[]; controls: { payable: { rowsPaise: number; ledgerPaise: number }; receivable: { rowsPaise: number; ledgerPaise: number }; ledgers: Array<{ code: string; balancePaise: number }> } };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-04-10T05:00:00Z') });
  w = await billWorld();
  await w.db.update(parties).set({ phone: '9876543210' }).where(eq(parties.id, w.vendorId));
  await postedBill(w, w.vendorId, 'SCT-45', '2027-03-10', 4_500_000);
  await postedBill(w, w.contractorId, 'RCW-20', '2027-03-12', 2_000_000);
  // A supplier billed and paid in full: nothing to confirm.
  await postedBill(w, w.mhVendorId, 'PS-10', '2027-02-01', 1_000_000);
  await postedPayment(w, w.mhVendorId, '2027-02-05', 1_000_000);
  // A client who owes ₹1,18,000 on an invoice, and another who paid ₹20,000 in advance.
  await outputInvoice(w, '2027-03-01', 10_000_000, 1800);
  await clientReceipt(w, '2027-03-05', 2_000_000, w.clientId);
  const body = multipart({ meta: JSON.stringify({ title: 'Fictional supplier confirmation', category: 'vendor', partyId: w.vendorId }) }, { filename: 'reply.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  replyId = ok(await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload }), 201).id;
}, 90_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

describe('balance confirmations', () => {
  it('zero balances are left out', async () => {
    const { rows } = await list();
    expect(rows.find((r) => r.partyId === w.vendorId)).toMatchObject({ type: 'vendor', balancePaise: 4_500_000, retentionPaise: 0, state: 'pending', confirmation: null });
    expect(rows.find((r) => r.partyId === w.mhVendorId)).toBeUndefined();
  });

  it('totals tie to the control accounts', async () => {
    const { rows, controls } = await list();
    const sum = (types: string[]) => rows.filter((r) => types.includes(r.type)).reduce((s, r) => s + r.balancePaise, 0);
    expect(sum(['vendor', 'contractor'])).toBe(6_500_000);
    expect(controls.ledgers.find((l) => l.code === '2110')?.balancePaise).toBe(6_500_000);
    expect(controls.payable).toEqual({ rowsPaise: 6_500_000, ledgerPaise: 6_500_000 });
    expect(sum(['client'])).toBe(11_800_000 - 2_000_000);
    expect(controls.receivable).toEqual({ rowsPaise: 9_800_000, ledgerPaise: 9_800_000 });
    expect(rows.find((r) => r.partyId === w.clientId)).toMatchObject({ balancePaise: -2_000_000 });
  });

  it('share text names the balance and retention', async () => {
    const s = ok(await call(w.app, w.accountant, 'GET', `/api/reports/balance-confirmations/share-text?partyId=${w.vendorId}&asOf=${AS_OF}`));
    expect(s.phone).toBe('9876543210');
    expect(s.text).toContain('₹45,000');
    expect(s.text).toContain('retention held');
    expect(s.text).toContain('31 Mar 2027');
    expect(s.text).toMatch(/we owe you ₹45,000 \(retention held ₹0\)\. Please confirm, or send your statement\. – Aghora Buildcon$/);
    const c = ok(await call(w.app, w.accountant, 'GET', `/api/reports/balance-confirmations/share-text?partyId=${w.gstClientId}&asOf=${AS_OF}`));
    expect(c.text).toContain('you owe us ₹1,18,000.');
  });

  it('confirmed needs the reply filed', async () => {
    const bare = await call(w.app, w.accountant, 'POST', '/api/balance-confirmations', { partyId: w.vendorId, asOf: AS_OF, status: 'confirmed' });
    expect(bare.statusCode).toBe(422);
    expect(bare.json()).toMatchObject({ code: 'CONFIRMATION_NEEDS_REPLY', message: ERROR_MESSAGES.CONFIRMATION_NEEDS_REPLY });
    const differs = await call(w.app, w.accountant, 'POST', '/api/balance-confirmations', { partyId: w.contractorId, asOf: AS_OF, status: 'differs', note: ' ' });
    expect(differs.statusCode).toBe(422);
    expect(differs.json()).toMatchObject({ code: 'DIFFERS_NEEDS_NOTE', message: ERROR_MESSAGES.DIFFERS_NEEDS_NOTE });
    expect((await call(w.app, w.supervisor, 'GET', `/api/reports/balance-confirmations?asOf=${AS_OF}`)).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', '/api/balance-confirmations', { partyId: w.vendorId, asOf: AS_OF, status: 'confirmed', replyDocumentId: replyId })).statusCode).toBe(403);
    ok(await call(w.app, w.accountant, 'POST', '/api/balance-confirmations', { partyId: w.vendorId, asOf: AS_OF, status: 'confirmed', replyDocumentId: replyId }), 201);
    ok(await call(w.app, w.accountant, 'POST', '/api/balance-confirmations', { partyId: w.contractorId, asOf: AS_OF, status: 'differs', note: 'Their ledger shows ₹2,500 more' }), 201);
    const { rows } = await list();
    expect(rows.find((r) => r.partyId === w.vendorId)).toMatchObject({ state: 'confirmed', confirmation: { balancePaise: 4_500_000, status: 'confirmed' } });
    expect(rows.find((r) => r.partyId === w.contractorId)).toMatchObject({ state: 'differs' });
  });

  it('review M-13: the reply must be filed under the same party', async () => {
    const body = multipart({ meta: JSON.stringify({ title: 'Fictional contractor letter', category: 'contractor', partyId: w.contractorId }) }, { filename: 'other.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
    const otherId = ok(await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload }), 201).id;
    const wrong = await call(w.app, w.accountant, 'POST', '/api/balance-confirmations', { partyId: w.mhVendorId, asOf: AS_OF, status: 'confirmed', replyDocumentId: otherId });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json()).toMatchObject({ code: 'CONFIRMATION_NEEDS_REPLY', message: ERROR_MESSAGES.CONFIRMATION_NEEDS_REPLY });
  });

  it('a back-dated entry marks it changed', async () => {
    await postedBill(w, w.vendorId, 'SCT-5', '2027-03-30', 500_000);
    const { rows } = await list();
    expect(rows.find((r) => r.partyId === w.vendorId)).toMatchObject({ state: 'changed_since', balancePaise: 5_000_000, confirmation: { balancePaise: 4_500_000 } });
  });

  it('CSV for the CA', async () => {
    const res = await call(w.app, w.accountant, 'GET', `/api/reports/balance-confirmations?asOf=${AS_OF}&format=csv`);
    expect(res.statusCode).toBe(200);
    const [head, ...lines] = res.body.split('\r\n');
    expect(head).toBe('party,type,balance,retention_held,state,confirmed_balance,recorded_on,note');
    expect(lines.some((l) => l.includes('changed_since') && l.includes('50000.00') && l.includes('45000.00'))).toBe(true);
  });
});
