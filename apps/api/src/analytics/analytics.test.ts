import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { gstReturnMonth, headOf } from './analytics.js';

let w: BillWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

async function voucher(body: Record<string, unknown>, submitOnly = false) {
  const v = await ok(await go(w.accountant, 'POST', '/api/vouchers', body), 201);
  if (body.type !== 'journal' && body.type !== 'contra') await attachReceipt(w, v.id);
  await ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`));
  if (submitOnly) return v.id as string;
  await ok(await go(w.manager, 'POST', `/api/vouchers/${v.id}/verify`));
  await ok(await go(w.owner, 'POST', `/api/vouchers/${v.id}/approve`));
  return v.id as string;
}

beforeAll(async () => {
  w = await billWorld();
  // Receipts here land in Cash in Hand above the cash receipt limit (Pass 9, 1.2), which is tested in vouchers/cashLimits.test.ts.
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  w.A['5200'] = (await systemAccount(w.db, '5200')).id;
  // November: ₹2,00,000 cement and ₹50,000 labour paid in cash on P-1.
  await voucher({ type: 'payment', date: '2026-11-15', narration: 'Cement, cash', projectId: w.projectId, lines: [{ accountId: w.A['5100'], projectId: w.projectId, debitPaise: 20_000_000 }, { accountId: w.A['1110'], creditPaise: 20_000_000 }] });
  await voucher({ type: 'payment', date: '2026-11-20', narration: 'Mason gang', projectId: w.projectId, lines: [{ accountId: w.A['5200'], projectId: w.projectId, debitPaise: 5_000_000 }, { accountId: w.A['1110'], creditPaise: 5_000_000 }] });
  // December: ₹3,00,000 received from the client, ₹10,000 moved to site imprest (contra, not a flow).
  await voucher({ type: 'receipt', date: '2026-12-01', narration: 'Client advance', projectId: w.projectId, lines: [{ accountId: w.A['1110'], debitPaise: 30_000_000 }, { accountId: w.A['1130'], partyId: w.clientId, projectId: w.projectId, creditPaise: 30_000_000 }] });
  await voucher({ type: 'contra', date: '2026-12-02', narration: 'Imprest top-up', lines: [{ accountId: w.A['1160'], projectId: w.projectId, debitPaise: 1_000_000 }, { accountId: w.A['1110'], creditPaise: 1_000_000 }] });
  // An unpaid tax invoice and a payment waiting for approval.
  const inv = await ok(
    await go(w.accountant, 'POST', '/api/sales-invoices', { partyId: w.gstClientId, projectId: w.projectId, invoiceDate: '2026-12-10', placeOfSupply: '23', lines: [{ description: 'RA bill 1', sac: '995411', taxablePaise: 10_000_000, gstBps: 1800 }] }),
    201,
  );
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/sales-invoices/${inv.id}/${a}`));
  await voucher({ type: 'payment', date: '2026-12-11', narration: 'Shuttering hire', lines: [{ accountId: w.A['5800'], debitPaise: 750_000 }, { accountId: w.A['1110'], creditPaise: 750_000 }] }, true);
});

afterAll(async () => {
  await w.ctx.close();
});

describe('project budgets', () => {
  it('the owner sets a budget by cost head; it is audited and replaces the previous one', async () => {
    const body = { lines: [{ head: 'material', amountPaise: 100_000_000 }, { head: 'labour', amountPaise: 40_000_000 }, { head: 'other', amountPaise: 0 }], note: 'Approved estimate rev 2' };
    expect((await go(w.manager, 'PUT', `/api/projects/${w.projectId}/budget`, body)).statusCode).toBe(403);
    expect((await go(w.owner, 'PUT', `/api/projects/${w.projectId}/budget`, { lines: [{ head: 'material', amountPaise: 1 }, { head: 'material', amountPaise: 2 }] })).statusCode).toBe(400);
    const row = await ok(await go(w.owner, 'PUT', `/api/projects/${w.projectId}/budget`, body));
    expect(row).toMatchObject({ projectCode: 'P-1', hasBudget: true, budgetPaise: 140_000_000, actualPaise: 25_000_000 });
    expect(row.heads).toEqual([
      { head: 'material', budgetPaise: 100_000_000, actualPaise: 20_000_000, committedPaise: 0 },
      { head: 'labour', budgetPaise: 40_000_000, actualPaise: 5_000_000, committedPaise: 0 },
      { head: 'subcontract', budgetPaise: 0, actualPaise: 0, committedPaise: 0 },
      { head: 'assets', budgetPaise: 0, actualPaise: 0, committedPaise: 0 },
      { head: 'wastage', budgetPaise: 0, actualPaise: 0, committedPaise: 0 },
      { head: 'other', budgetPaise: 0, actualPaise: 0, committedPaise: 0 },
    ]);
    const again = await ok(await go(w.owner, 'PUT', `/api/projects/${w.projectId}/budget`, { lines: [{ head: 'material', amountPaise: 90_000_000 }] }));
    expect(again.budgetPaise).toBe(90_000_000);
    const audit = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'project_budgets'), eq(auditLog.entityId, w.projectId)));
    expect(audit).toHaveLength(2);
    expect(audit[1]!.before).toEqual([{ head: 'material', amountPaise: 100_000_000 }, { head: 'labour', amountPaise: 40_000_000 }]);
    expect((await ok(await go(w.accountant, 'GET', `/api/projects/${w.projectId}/budget`))).budgetPaise).toBe(90_000_000);
    const all = await ok(await go(w.manager, 'GET', '/api/analytics/budgets'));
    expect(all.map((p: { projectCode: string }) => p.projectCode)).toEqual(['P-1', 'P-2']);
    expect((await go(w.owner, 'PUT', '/api/projects/00000000-0000-4000-8000-000000000000/budget', { lines: [] })).statusCode).toBe(404);
  });

  it('maps ledgers to cost heads', () => {
    expect(['5100', '5200', '5300', '5400', '1210', '5800', '4100', '1110'].map(headOf)).toEqual(['material', 'labour', 'subcontract', 'assets', 'assets', 'other', null, null]);
  });
});

describe('GET /api/analytics', () => {
  it('gives monthly inflows and outflows (contra left out), zero-filled, for the period', async () => {
    const a = await ok(await go(w.owner, 'GET', '/api/analytics?from=2026-10-01&to=2026-12-31'));
    expect(a.cashflow.months).toEqual([
      { month: '2026-10', inflowPaise: 0, outflowPaise: 0, netPaise: 0 },
      { month: '2026-11', inflowPaise: 0, outflowPaise: 25_000_000, netPaise: -25_000_000 },
      { month: '2026-12', inflowPaise: 30_000_000, outflowPaise: 0, netPaise: 30_000_000 },
    ]);
    const other = await ok(await go(w.owner, 'GET', `/api/analytics?from=2026-10-01&to=2026-12-31&projectId=${w.otherProjectId}`));
    expect(other.cashflow.inflowPaise + other.cashflow.outflowPaise).toBe(0);
    expect(other.budgets.map((b: { projectCode: string }) => b.projectCode)).toEqual(['P-2']);
    expect((await go(w.owner, 'GET', '/api/analytics?from=2026-12-31&to=2026-10-01')).statusCode).toBe(400);
  });

  it('forecasts 12 weeks from cash in hand and what is owed, overdue items in week 1', async () => {
    const { forecast } = await ok(await go(w.accountant, 'GET', '/api/analytics'));
    // Cash and imprest: -2,00,000 - 50,000 + 3,00,000 = ₹50,000.
    expect(forecast.openingPaise).toBe(5_000_000);
    expect(forecast.weeks).toHaveLength(12);
    expect(forecast.weeks[0].weekStart).toBe(todayIst());
    expect(forecast.weeks[0].receiptsPaise).toBe(11_800_000);
    expect(forecast.weeks[11].closingPaise).toBe(5_000_000 + 11_800_000);
    expect(forecast.upcoming[0]).toMatchObject({ kind: 'receipt', source: 'Sales invoice', party: 'Verma Developers', paise: 11_800_000, link: expect.stringMatching(/^\/invoices\//) });
    expect(forecast.overdueReceivablesPaise).toBe(todayIst() > '2026-12-10' ? 11_800_000 : 0);
  });

  it('counts approvals waiting, the governance strip and the GST month', async () => {
    const a = await ok(await go(w.owner, 'GET', '/api/analytics?to=2026-12-31&gstPeriod=2026-12'));
    expect(a.from).toBe('2026-04-01');
    expect(a.approvals).toMatchObject({ count: 1, valuePaise: 750_000, byType: [{ docType: 'voucher', label: 'Voucher', count: 1 }] });
    expect(a.governance).toEqual({ escalations: { open: 0, byLevel: [0, 0, 0] }, documents: { expiringSoon: 0, expired: 0 }, bank: { unreconciledLines: 0, unreconciledPaise: 0 } });
    expect(a.gst).toMatchObject({ period: '2026-12', outputTaxPaise: 1_800_000 });
    expect((await go(w.supervisor, 'GET', '/api/analytics')).statusCode).toBe(403);
    expect((await go(w.owner, 'GET', '/api/analytics?gstPeriod=2026-13')).statusCode).toBe(400);
  });

  it('shows the last finished month as the GST return month', () => {
    expect(gstReturnMonth('2026-12-12', '2026-12-12')).toBe('2026-11');
    expect(gstReturnMonth('2027-01-05', '2027-01-05')).toBe('2026-12');
    expect(gstReturnMonth('2026-09-30', '2026-12-12')).toBe('2026-09');
    expect(gstReturnMonth('2027-03-31', '2026-12-12')).toBe('2026-11');
  });
});

describe('dashboard design choice', () => {
  it('each user picks a design; the owner sets the company default; null goes back to it', async () => {
    expect(await ok(await go(w.supervisor, 'GET', '/api/dashboard/design'))).toEqual({ userDesign: null, companyDefault: 'classic', effective: 'classic', setupRunning: false });
    expect(await ok(await go(w.supervisor, 'PUT', '/api/dashboard/design', { designId: 'pass-01' }))).toEqual({ userDesign: 'pass-01', companyDefault: 'classic', effective: 'pass-01', setupRunning: false });
    expect((await go(w.supervisor, 'PUT', '/api/dashboard/design', { designId: 'Bad Id!' })).statusCode).toBe(400);
    expect((await go(w.manager, 'PUT', '/api/dashboard/design/default', { designId: 'pass-01' })).statusCode).toBe(403);
    await ok(await go(w.owner, 'PUT', '/api/dashboard/design/default', { designId: 'pass-01' }));
    expect((await ok(await go(w.accountant, 'GET', '/api/dashboard/design'))).effective).toBe('pass-01');
    await ok(await go(w.accountant, 'PUT', '/api/dashboard/design', { designId: 'classic' }));
    expect((await ok(await go(w.accountant, 'GET', '/api/dashboard/design'))).effective).toBe('classic');
    expect(await ok(await go(w.accountant, 'PUT', '/api/dashboard/design', { designId: null }))).toEqual({ userDesign: null, companyDefault: 'pass-01', effective: 'pass-01', setupRunning: false });
    const audit = await w.db.select().from(auditLog).where(eq(auditLog.entityId, 'dashboard.default_design'));
    expect(audit[0]!.after).toEqual({ value: 'pass-01' });
  });
});
