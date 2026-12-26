import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor, issuedWorkOrder, postedRaBill, verifiedMeasurement } from '../test/workOrders.js';

/** Pass 8, 3.5: pay an RA bill from its page, with Group 1's payables helper. */
let w: BillWorld;
let gupta: string;
let ra: { id: string; netPayablePaise: number; docNo: string };
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await billWorld();
  gupta = await contractor(w, 'Gupta Masonry', 'ABCPG1234K');
  const wo = await issuedWorkOrder(w, gupta, 'Brickwork', { qty: '200', retentionBps: 900 });
  await verifiedMeasurement(w, wo, '2026-12-10', '150');
  ra = await postedRaBill(w, wo.id, '2026-12-12');
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('pay an RA bill', () => {
  it('unpaid RA bill drafts its net payable', async () => {
    expect(ra.netPayablePaise).toBe(16_200_000);
    expect(ok(await go(w.accountant, 'GET', `/api/ra-bills/${ra.id}/payable`))).toEqual({ docPaise: 16_200_000, openPaise: 16_200_000, waitingPaise: 0, payNowPaise: 16_200_000, status: 'unpaid' });
    const v = ok(await go(w.accountant, 'POST', `/api/ra-bills/${ra.id}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] }), 201);
    expect(v).toMatchObject({ type: 'payment', status: 'draft', narration: `Payment against ${ra.docNo}`, projectId: w.projectId, amountPaise: 16_200_000 });
    expect(v.lines).toEqual([
      expect.objectContaining({ accountId: w.A['2110'], partyId: gupta, projectId: w.projectId, debitPaise: 16_200_000 }),
      expect.objectContaining({ accountId: w.A['1110'], creditPaise: 16_200_000 }),
    ]);
    await attachReceipt(w, v.id);
    for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await go(u, 'POST', `/api/vouchers/${v.id}/${action}`, {}));
    expect(ok(await go(w.accountant, 'GET', `/api/ra-bills/${ra.id}/payable`))).toMatchObject({ status: 'paid', openPaise: 0, payNowPaise: 0 });
    // The RA bills list and the bill page carry the paid status.
    const list = ok(await go(w.accountant, 'GET', '/api/ra-bills'));
    expect(list.find((r: { id: string }) => r.id === ra.id).payStatus).toEqual({ status: 'paid', openPaise: 0 });
  });

  it('cancelled RA bill cannot be paid', async () => {
    const wo = await issuedWorkOrder(w, gupta, 'Plaster', { qty: '200', retentionBps: 900 });
    await verifiedMeasurement(w, wo, '2026-12-10', '10');
    const other = await postedRaBill(w, wo.id, '2026-12-12');
    ok(await go(w.owner, 'POST', `/api/ra-bills/${other.id}/cancel`, { comment: 'Entered twice' }));
    const res = ok(await go(w.accountant, 'POST', `/api/ra-bills/${other.id}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] }), 409);
    expect(res).toMatchObject({ code: 'NOTHING_LEFT_TO_PAY', message: ERROR_MESSAGES.NOTHING_LEFT_TO_PAY });
  });

  it('supervisor cannot see or pay', async () => {
    expect((await go(w.supervisor, 'GET', `/api/ra-bills/${ra.id}/payable`)).statusCode).toBe(403);
    expect((await go(w.supervisor, 'POST', `/api/ra-bills/${ra.id}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] })).statusCode).toBe(403);
    expect((await go(w.manager, 'POST', `/api/ra-bills/${ra.id}/pay`, { date: '2026-12-20', cashBankAccountId: w.A['1110'] })).statusCode).toBe(403);
  });
});
