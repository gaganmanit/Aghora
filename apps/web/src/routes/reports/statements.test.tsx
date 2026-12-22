import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import { fyOf } from '@aghora/shared';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'tok', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
  );
});

const pl = {
  from: '2026-04-01',
  to: '2026-12-22',
  income: [{ accountId: 'g4', code: '4000', name: 'Income', amountPaise: 20_000_000, children: [{ accountId: 'a4100', code: '4100', name: 'Contract Revenue', amountPaise: 20_000_000 }] }],
  expenses: [{ accountId: 'g5', code: '5000', name: 'Direct Expenses', amountPaise: 10_000_000, children: [{ accountId: 'a5100', code: '5100', name: 'Materials Consumed', amountPaise: 10_000_000 }] }],
  totalIncomePaise: 20_000_000,
  totalExpensePaise: 10_000_000,
  profitPaise: 10_000_000,
};

const bs = (assets: number) => ({
  asOf: '2026-12-22',
  fyStart: '2026-04-01',
  assets: [{ accountId: 'g1', code: '1100', name: 'Current Assets', amountPaise: assets, children: [{ accountId: 'a1130', code: '1130', name: 'Sundry Debtors', amountPaise: assets }] }],
  liabilities: [{ accountId: 'g2', code: '2100', name: 'Current Liabilities', amountPaise: 15_400_000, children: [{ accountId: 'a2110', code: '2110', name: 'Sundry Creditors', amountPaise: 15_400_000 }] }],
  funds: [
    { accountId: 'g3', code: '3100', name: 'Partner Capital', amountPaise: 100_000_000, children: [{ accountId: 'a3101', code: '3101', name: 'Partner A Capital', amountPaise: 100_000_000 }] },
    { accountId: null, code: '', name: 'Profit this year (not yet shared)', amountPaise: 10_000_000 },
  ],
  profitThisYearPaise: 10_000_000,
  profitEarlierYearsPaise: 0,
  totalAssetsPaise: assets,
  totalLiabilitiesAndFundsPaise: 125_400_000,
});

describe('Profit and loss', () => {
  it('shows income, expenses and the profit', async () => {
    server.use(http.get('/api/reports/profit-loss', () => HttpResponse.json(pl)));
    renderApp('/reports?tab=pl');
    const table = await screen.findByRole('table', { name: 'Profit and loss' });
    expect(within(table).getByText('Contract Revenue')).toBeTruthy();
    expect(within(table).getByText('Materials Consumed')).toBeTruthy();
    expect(within(table).getByText('Profit')).toBeTruthy();
    expect(within(table).getAllByText('₹1,00,000.00').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeTruthy();
  });

  it('does not repeat the heading and total when the account group has the same name', async () => {
    const expenses = [{ accountId: 'g5', code: '5000', name: 'Expenses', amountPaise: 5_000_000, children: [{ accountId: 'a5500', code: '5500', name: 'Site Expenses', amountPaise: 5_000_000 }] }];
    server.use(http.get('/api/reports/profit-loss', () => HttpResponse.json({ ...pl, expenses, totalExpensePaise: 5_000_000, profitPaise: 15_000_000 })));
    renderApp('/reports?tab=pl');
    const table = await screen.findByRole('table', { name: 'Profit and loss' });
    expect(within(table).getByText('Site Expenses')).toBeTruthy();
    expect(within(table).getAllByText('Expenses')).toHaveLength(1);
    expect(within(table).getAllByText('Total expenses')).toHaveLength(1);
  });
});

describe('Balance sheet', () => {
  it('says Both sides agree when the totals are equal', async () => {
    let asOf: string | null = null;
    server.use(
      http.get('/api/reports/balance-sheet', ({ request }) => {
        asOf = new URL(request.url).searchParams.get('asOf');
        return HttpResponse.json(bs(125_400_000));
      }),
    );
    renderApp('/reports?tab=bs&asOf=2026-12-22');
    expect(await screen.findByText('Both sides agree')).toBeTruthy();
    expect(asOf).toBe('2026-12-22');
    expect(screen.getByText('Profit this year (not yet shared)')).toBeTruthy();
    const totalRow = (table: string, label: string) => within(screen.getByRole('table', { name: table })).getByText(label).closest('tr')!;
    expect(within(totalRow('Assets', 'Total assets')).getByText('₹12,54,000.00')).toBeTruthy();
    expect(within(totalRow("Liabilities and partners' funds", 'Total liabilities and funds')).getByText('₹12,54,000.00')).toBeTruthy();
  });

  it('shows the difference when the sides do not agree', async () => {
    server.use(http.get('/api/reports/balance-sheet', () => HttpResponse.json(bs(125_300_000))));
    renderApp('/reports?tab=bs&asOf=2026-12-22');
    expect(await screen.findByText('Sides differ by ₹1,000.00')).toBeTruthy();
    expect(screen.queryByText('Both sides agree')).toBeNull();
  });
});

describe('TDS register', () => {
  it('shows deducted, deposited and short by month, with the status and PAN note', async () => {
    let fy: string | null = null;
    server.use(
      http.get('/api/reports/tds-register', ({ request }) => {
        fy = new URL(request.url).searchParams.get('fy');
        return HttpResponse.json({
          fy: '26-27',
          today: '2026-12-08',
          months: [
            { month: '2026-11', section: '194C-OTH', deductedPaise: 200_000, depositedPaise: 200_000, shortPaise: 0, dueOn: '2026-12-07', status: 'paid' },
            { month: '2026-11', section: '194C-IND', deductedPaise: 150_000, depositedPaise: 0, shortPaise: 150_000, dueOn: '2026-12-07', status: 'overdue' },
          ],
          parties: [{ partyId: 'p1', name: 'Ram Civil Works', pan: null, section: '194C-IND', deductedPaise: 150_000, note: 'PAN missing (higher TDS may apply)' }],
        });
      }),
    );
    renderApp('/reports?tab=tds&fy=26-27');
    const months = await screen.findByRole('table', { name: 'TDS by month' });
    expect(fy).toBe('26-27');
    expect(within(months).getByText('Overdue')).toBeTruthy();
    expect(within(months).getByText('Paid')).toBeTruthy();
    expect(within(months).getAllByText('₹1,500.00').length).toBeGreaterThan(0);
    expect(screen.getByText('Deposits are applied to the oldest month first.')).toBeTruthy();
    const parties = screen.getByRole('table', { name: 'TDS by party' });
    expect(within(parties).getByText('PAN missing (higher TDS may apply)')).toBeTruthy();
  });

  it('asks for the current financial year by default', async () => {
    let fy: string | null = null;
    server.use(
      http.get('/api/reports/tds-register', ({ request }) => {
        fy = new URL(request.url).searchParams.get('fy');
        return HttpResponse.json({ fy, today: '2026-12-22', months: [], parties: [] });
      }),
    );
    renderApp('/reports?tab=tds');
    expect(await screen.findByText('No TDS in this year.')).toBeTruthy();
    expect(fy).toBe(fyOf(todayIst()));
  });
});

describe('Small supplier dues', () => {
  it('lists micro and small supplier bills with due date and status, and the CA note', async () => {
    server.use(
      http.get('/api/reports/msme-dues', () =>
        HttpResponse.json({
          today: '2026-12-22',
          note: 'Section 43B(h) covers micro and small suppliers. CA to confirm.',
          bills: [
            { billId: 'b1', billNo: 'SC/101', billDate: '2026-11-01', partyId: 'p1', partyName: 'Shree Cement', msmeType: 'micro', udyamNo: 'UDYAM-MP-12-1234567', creditDays: 60, outstandingPaise: 11_800_000, dueDate: '2026-12-16', daysLeft: -6, status: 'Late' },
            { billId: 'b2', billNo: 'SC/102', billDate: '2026-12-10', partyId: 'p1', partyName: 'Shree Cement', msmeType: 'micro', udyamNo: 'UDYAM-MP-12-1234567', creditDays: null, outstandingPaise: 500_000, dueDate: '2026-12-25', daysLeft: 3, status: 'Due' },
          ],
          mediumSuppliers: [{ partyId: 'p2', name: 'Pune Steel' }],
        }),
      ),
    );
    renderApp('/reports?tab=msme');
    const table = await screen.findByRole('table', { name: 'Small supplier dues' });
    expect(within(table).getByText('Late')).toBeTruthy();
    expect(within(table).getByText('Due')).toBeTruthy();
    expect(within(table).getByText('6 days late')).toBeTruthy();
    expect(within(table).getByText('3 days left')).toBeTruthy();
    expect(screen.getByText('Section 43B(h) covers micro and small suppliers. CA to confirm.')).toBeTruthy();
    expect(screen.getByText(/Pune Steel/)).toBeTruthy();
  });
});
