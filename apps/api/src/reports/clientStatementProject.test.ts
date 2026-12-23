import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, type BillWorld } from '../test/fixtures.js';

/**
 * Pass 8, Group 4 fix (b): a demand invoice posts Dr 1130 without a project (only its 4100 line
 * carries one), so the statement filtered by the booking's project used to drop the demands and
 * show the receipts as an advance. The filter now finds a sales invoice's lines through the
 * invoice's own project.
 */
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
async function post(path: string, id: string) {
  if (path === 'vouchers') await attachReceipt(w, id);
  ok(await call(w.app, w.accountant, 'POST', `/api/${path}/${id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/${path}/${id}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/${path}/${id}/approve`, {}));
}
async function booking(projectId: string, amountPaise: number) {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/STM/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-11-01', agreementDate: '2026-11-01', agreementValuePaise: amountPaise, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  const [s] = await w.db.insert(bookingStages).values({ bookingId: b!.id, lineNo: 1, name: 'Plinth', bps: 10000, amountPaise }).returning();
  const { invoiceId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${b!.id}/stages/${s!.id}/demand`, { invoiceDate: '2026-11-25', dueDate: '2026-12-05', earlyReason: 'Fictional stage done' }), 201);
  await post('sales-invoices', invoiceId);
  return { id: b!.id, invoiceId };
}

let cancelledInvoiceId: string;
beforeAll(async () => {
  w = await billWorld();
  // Receipts here land in Cash in Hand above the cash receipt limit (Pass 9, 1.2), which is tested in vouchers/cashLimits.test.ts.
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  // Project A: a demand of ₹10,00,000 and a receipt of ₹4,00,000. Project B: a demand of ₹7,00,000.
  const a = await booking(w.projectId, 100_000_000);
  const { voucherId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${a.id}/receipts`, { kind: 'payment', date: '2026-12-02', cashBankAccountId: w.A['1110'], amountPaise: 40_000_000 }), 201);
  await post('vouchers', voucherId);
  await booking(w.otherProjectId, 70_000_000);
  // A second demand on project A, then cancelled: the reversal must follow it into the filter.
  const c = await booking(w.projectId, 20_000_000);
  cancelledInvoiceId = c.invoiceId;
  ok(await call(w.app, w.owner, 'POST', `/api/sales-invoices/${c.invoiceId}/cancel`, { comment: 'Fictional wrong stage', date: '2026-12-03' }));
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe("client statement for one booking's project", () => {
  it('includes the demand of that project and not of another', async () => {
    const s = ok(await call(w.app, w.accountant, 'GET', `/api/parties/${w.gstClientId}/statement?from=2026-11-01&to=2026-12-31&projectId=${w.projectId}`));
    const debits = s.rows.filter((r: { debitPaise: number }) => r.debitPaise > 0).map((r: { debitPaise: number }) => r.debitPaise);
    expect(debits).toContain(100_000_000);
    expect(debits).not.toContain(70_000_000);
    expect(s.closingPaise).toBe(60_000_000);
    expect(s.side).toBe('they_owe');
  });

  it("a cancelled demand and its reversal both stay in the project's statement", async () => {
    const s = ok(await call(w.app, w.accountant, 'GET', `/api/parties/${w.gstClientId}/statement?from=2026-11-01&to=2026-12-31&projectId=${w.projectId}`));
    expect(cancelledInvoiceId).toBeTruthy();
    expect(s.rows.filter((r: { debitPaise: number; creditPaise: number }) => r.debitPaise === 20_000_000 || r.creditPaise === 20_000_000)).toHaveLength(2);
  });

  it("the other project's statement has only its own demand", async () => {
    const s = ok(await call(w.app, w.accountant, 'GET', `/api/parties/${w.gstClientId}/statement?from=2026-11-01&to=2026-12-31&projectId=${w.otherProjectId}`));
    expect(s.rows.map((r: { debitPaise: number }) => r.debitPaise)).toEqual([70_000_000]);
    expect(s.closingPaise).toBe(70_000_000);
  });

  it('without a project every line is still there', async () => {
    const s = ok(await call(w.app, w.accountant, 'GET', `/api/parties/${w.gstClientId}/statement?from=2026-11-01&to=2026-12-31`));
    expect(s.closingPaise).toBe(130_000_000);
  });
});
