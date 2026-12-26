import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, type PostLine } from '../accounting/posting.js';
import { accounts } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { eq } from 'drizzle-orm';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { createTestDb } from '../test/helpers.js';
import { seed } from '../db/seed.js';
import { balanceSheet, profitAndLoss } from './financialStatements.js';
import { trialBalance } from './trial-balance.js';

let w: BillWorld;
let capitalId: string;

async function post(date: string, narration: string, lines: PostLine[]) {
  const id = crypto.randomUUID();
  await w.db.transaction((tx) =>
    postEntry(tx, { date, narration, sourceType: 'test', sourceId: id, prefix: 'JV', lines }, { id: w.owner.id, role: 'owner' }),
  );
}

/**
 * The plan's fixture: partner capital ₹10,00,000 into cash; a material bill of ₹1,00,000 +
 * ₹18,000 GST (input CGST and SGST); a client invoice of ₹2,00,000 + ₹36,000 GST. Profit is
 * ₹1,00,000 and the balance sheet totals ₹12,54,000 on both sides.
 */
beforeAll(async () => {
  w = await billWorld();
  const res = await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Anil Sharma', profitShareBps: 5000 });
  expect(res.statusCode, res.body).toBe(201);
  const [ledger] = await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.partyId, res.json().id));
  capitalId = ledger!.id;
  const A = w.A;
  await post('2026-11-02', 'Capital brought in', [
    { accountId: A['1110']!, debitPaise: 100_000_000 },
    { accountId: capitalId, creditPaise: 100_000_000 },
  ]);
  await post('2026-11-10', 'Cement bill', [
    { accountId: A['5100']!, projectId: w.projectId, debitPaise: 10_000_000 },
    { accountId: A['1170']!, debitPaise: 900_000 },
    { accountId: A['1171']!, debitPaise: 900_000 },
    { accountId: A['2110']!, partyId: w.vendorId, creditPaise: 11_800_000 },
  ]);
  await post('2026-11-20', 'Running bill 1', [
    { accountId: A['1130']!, partyId: w.clientId, debitPaise: 23_600_000 },
    { accountId: A['4100']!, projectId: w.projectId, creditPaise: 20_000_000 },
    { accountId: A['2130']!, creditPaise: 1_800_000 },
    { accountId: A['2131']!, creditPaise: 1_800_000 },
  ]);
});
afterAll(async () => {
  await w.ctx.close();
});

describe('profit and loss', () => {
  it('profit is income less expenses', async () => {
    const pl = await profitAndLoss(w.db, '2026-04-01', '2026-12-31');
    expect(pl.totalIncomePaise).toBe(20_000_000);
    expect(pl.totalExpensePaise).toBe(10_000_000);
    expect(pl.profitPaise).toBe(10_000_000);
    expect(pl.income).toEqual([
      expect.objectContaining({ code: '4000', amountPaise: 20_000_000, children: [expect.objectContaining({ code: '4100', amountPaise: 20_000_000 })] }),
    ]);
  });

  it('a period before the entries shows nothing', async () => {
    const pl = await profitAndLoss(w.db, '2026-04-01', '2026-10-31');
    expect(pl).toMatchObject({ income: [], expenses: [], profitPaise: 0 });
  });
});

describe('balance sheet', () => {
  it('balance sheet balances', async () => {
    const bs = await balanceSheet(w.db, '2026-12-31');
    expect(bs.totalAssetsPaise).toBe(125_400_000);
    expect(bs.totalLiabilitiesAndFundsPaise).toBe(125_400_000);
    expect(bs.profitThisYearPaise).toBe(10_000_000);
    expect(bs.liabilities.reduce((s, g) => s + g.amountPaise, 0)).toBe(15_400_000);
    const names = bs.funds.map((g) => g.name);
    expect(names).toContain('Profit this year (not yet shared)');
    expect(bs.funds.find((g) => g.code === '3100')!.children).toEqual([expect.objectContaining({ accountId: capitalId, amountPaise: 100_000_000 })]);
  });

  it('shows last year profit as profit of earlier years in the next year', async () => {
    const bs = await balanceSheet(w.db, '2027-04-10');
    expect(bs.profitThisYearPaise).toBe(0);
    expect(bs.funds.find((g) => g.name === 'Profit of earlier years')).toMatchObject({ amountPaise: 10_000_000 });
    expect(bs.totalAssetsPaise).toBe(bs.totalLiabilitiesAndFundsPaise);
  });

  it('draft entries are ignored', async () => {
    const draft = await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
      partyId: w.contractorId,
      billNo: 'DRAFT-1',
      billDate: '2026-12-01',
      projectId: w.projectId,
      placeOfSupply: '23',
      lines: [{ description: 'Sand', accountId: w.A['5100'], qty: '1', unit: 'load', ratePaise: 500_000, gstBps: 500 }],
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const pl = await profitAndLoss(w.db, '2026-04-01', '2026-12-31');
    expect(pl.profitPaise).toBe(10_000_000);
    const bs = await balanceSheet(w.db, '2026-12-31');
    expect(bs.totalAssetsPaise).toBe(125_400_000);
  });
});

describe('the statements tie out with the trial balance', () => {
  it('profit equals trial balance income less expenses, and the balance sheet balances', async () => {
    const kinds = new Map((await w.db.select({ code: accounts.code, kind: accounts.kind }).from(accounts)).map((a) => [a.code, a.kind]));
    for (const [from, to] of [['2026-04-01', '2026-11-15'], ['2026-04-01', '2026-12-31']] as const) {
      const tb = await trialBalance(w.db, from, to);
      let income = 0;
      let expense = 0;
      for (const r of tb.rows) {
        if (kinds.get(r.code) === 'income') income += r.creditPaise - r.debitPaise;
        if (kinds.get(r.code) === 'expense') expense += r.debitPaise - r.creditPaise;
      }
      const pl = await profitAndLoss(w.db, from, to);
      expect(pl.profitPaise).toBe(income - expense);
      const bs = await balanceSheet(w.db, to);
      expect(bs.totalAssetsPaise).toBe(bs.totalLiabilitiesAndFundsPaise);
      expect(bs.profitThisYearPaise).toBe(pl.profitPaise);
    }
  });

  it('a freshly seeded ledger balances at nil', async () => {
    const t = await createTestDb();
    try {
      await seed(t.db, {});
      const bs = await balanceSheet(t.db, '2026-12-31');
      expect(bs).toMatchObject({ totalAssetsPaise: 0, totalLiabilitiesAndFundsPaise: 0, profitThisYearPaise: 0 });
    } finally {
      await t.drop();
    }
  });
});

describe('routes', () => {
  it('csv has a header row and totals', async () => {
    const pl = await call(w.app, w.accountant, 'GET', '/api/reports/profit-loss?from=2026-04-01&to=2026-12-31&format=csv');
    expect(pl.statusCode, pl.body).toBe(200);
    expect(pl.headers['content-type']).toContain('text/csv');
    const plRows = pl.body.trim().split('\r\n');
    expect(plRows[0]).toBe('Section,Group,Code,Name,Amount');
    expect(plRows).toContain('Total,,,Total income,200000.00');
    expect(plRows.at(-1)).toBe('Total,,,Profit,100000.00');

    const bs = await call(w.app, w.manager, 'GET', '/api/reports/balance-sheet?asOf=2026-12-31&format=csv');
    expect(bs.statusCode, bs.body).toBe(200);
    const bsRows = bs.body.trim().split('\r\n');
    expect(bsRows[0]).toBe('Section,Group,Code,Name,Amount');
    expect(bsRows).toContain('Total,,,Total assets,1254000.00');
    expect(bsRows).toContain('Total,,,Total liabilities and funds,1254000.00');
  });

  it('a formula in a ledger name is not run by the spreadsheet', async () => {
    await w.db.update(parties).set({ name: '=HYPERLINK("x")' }).where(eq(parties.type, 'partner'));
    await w.db.update(accounts).set({ name: '=HYPERLINK("x") Capital' }).where(eq(accounts.id, capitalId));
    const bs = await call(w.app, w.owner, 'GET', '/api/reports/balance-sheet?asOf=2026-12-31&format=csv');
    expect(bs.body).toContain(`'=HYPERLINK`);
  });

  it('supervisors cannot see the statements', async () => {
    const res = await call(w.app, w.supervisor, 'GET', '/api/reports/profit-loss?from=2026-04-01&to=2026-12-31');
    expect(res.statusCode).toBe(403);
    const bs = await call(w.app, w.supervisor, 'GET', '/api/reports/balance-sheet?asOf=2026-12-31');
    expect(bs.statusCode).toBe(403);
  });

  it('json carries the groups', async () => {
    const res = await call(w.app, w.owner, 'GET', '/api/reports/balance-sheet?asOf=2026-12-31');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ asOf: '2026-12-31', fyStart: '2026-04-01', totalAssetsPaise: 125_400_000 });
    expect((await systemAccount(w.db, '1110')).id).toBe(res.json().assets[0].children[0].accountId);
  });
});
