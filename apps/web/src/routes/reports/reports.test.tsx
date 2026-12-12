import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { drCr, fyStart, marginPct, previousMonth, quickRanges, rangeOf } from './params';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'tok', refreshToken: 'r' });
});

function asUser(role: Parameters<typeof user>[0]) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
  );
}

const tb = (debit: number, credit: number) => ({
  from: '2026-04-01',
  to: '2026-12-11',
  rows: [
    { code: '1110', name: 'Cash in Hand', debitPaise: debit, creditPaise: 0 },
    { code: '4200', name: 'Other Income', debitPaise: 0, creditPaise: credit },
  ],
  totals: { debitPaise: debit, creditPaise: credit },
});

describe('Trial balance', () => {
  it('says Balanced when the totals are equal', async () => {
    asUser('accountant');
    server.use(http.get('/api/reports/trial-balance', () => HttpResponse.json(tb(500000, 500000))));
    renderApp('/reports?tab=trial');
    expect(await screen.findByText('Balanced')).toBeTruthy();
    expect(screen.queryByText(/NOT balanced/)).toBeNull();
    expect(screen.getByText('Cash in Hand')).toBeTruthy();
  });

  it('shows the difference when the totals differ', async () => {
    asUser('accountant');
    server.use(http.get('/api/reports/trial-balance', () => HttpResponse.json(tb(500000, 499900))));
    renderApp('/reports?tab=trial');
    expect(await screen.findByText('NOT balanced — difference ₹1.00')).toBeTruthy();
    expect(screen.queryByText('Balanced')).toBeNull();
  });

  it('asks for the current FY to date by default', async () => {
    asUser('accountant');
    let url: URL | undefined;
    server.use(
      http.get('/api/reports/trial-balance', ({ request }) => {
        url = new URL(request.url);
        return HttpResponse.json(tb(0, 0));
      }),
    );
    renderApp('/reports?tab=trial');
    await screen.findByText('Balanced');
    const { from, to } = rangeOf({});
    expect(url?.searchParams.get('from')).toBe(from);
    expect(url?.searchParams.get('to')).toBe(to);
  });
});

describe('Ledger', () => {
  const report = {
    accountId: ACCOUNTS.cash.id,
    accountCode: '1110',
    accountName: 'Cash in Hand',
    from: '2026-04-01',
    to: '2026-12-11',
    openingPaise: 0,
    rows: [
      { date: '2026-05-02', entryNo: 'JV-1', narration: 'Cash received', debitPaise: 120000, creditPaise: 0, balancePaise: 120000 },
      { date: '2026-05-03', entryNo: 'JV-2', narration: 'Paid out', debitPaise: 0, creditPaise: 170000, balancePaise: -50000 },
    ],
    closingPaise: -50000,
  };

  it('renders opening, running balance with Dr/Cr, and closing', async () => {
    asUser('manager');
    server.use(http.get('/api/reports/ledger', () => HttpResponse.json(report)));
    renderApp(`/reports?tab=ledger&accountId=${ACCOUNTS.cash.id}`);
    expect(await screen.findByText('₹1,200.00 Dr')).toBeTruthy();
    expect(screen.getAllByText('₹500.00 Cr')).toHaveLength(2); // second row and closing
    expect(screen.getByText('Opening balance')).toBeTruthy();
    expect(screen.getByText('Closing balance')).toBeTruthy();
  });

  it('offers every ledger account on Ledger but only cash and bank on Cash & bank book', async () => {
    asUser('manager');
    renderApp('/reports?tab=ledger');
    const picker = await screen.findByRole('combobox', { name: 'Account' });
    await within(picker).findByText('5100 Materials');
    expect(within(picker).queryByText('1200 Fixed Assets')).toBeNull(); // group accounts are not ledgers

    await userEvent.click(screen.getByRole('tab', { name: 'Cash & bank book' }));
    await waitFor(() => expect(within(screen.getByRole('combobox', { name: 'Account' })).queryByText('5100 Materials')).toBeNull());
    expect(within(screen.getByRole('combobox', { name: 'Account' })).getByText('1121 HDFC Bank')).toBeTruthy();
  });

  it('narrows the account list as you type', async () => {
    asUser('manager');
    renderApp('/reports?tab=ledger');
    await within(await screen.findByRole('combobox', { name: 'Account' })).findByText('5100 Materials');
    await userEvent.type(screen.getByLabelText('Find account'), 'hdfc');
    const picker = screen.getByRole('combobox', { name: 'Account' });
    expect(within(picker).getByText('1121 HDFC Bank')).toBeTruthy();
    expect(within(picker).queryByText('5100 Materials')).toBeNull();
  });
});

describe('CSV download', () => {
  it('fetches ?format=csv with the bearer token and saves under the server filename', async () => {
    asUser('accountant');
    const calls: { url: URL; auth: string | null }[] = [];
    server.use(
      http.get('/api/reports/trial-balance', ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get('format') === 'csv') {
          calls.push({ url, auth: request.headers.get('authorization') });
          return new HttpResponse('Code,Name,Debit,Credit\r\n', {
            headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="trial-balance-2026-04-01-2026-12-11.csv"' },
          });
        }
        return HttpResponse.json(tb(100, 100));
      }),
    );
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });

    renderApp('/reports?tab=trial');
    await userEvent.click(await screen.findByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(saved).toEqual(['trial-balance-2026-04-01-2026-12-11.csv']));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.auth).toBe('Bearer tok');
    expect(calls[0]!.url.searchParams.get('to')).toBe(rangeOf({}).to);
  });
});

describe('Project cost and GST', () => {
  it('shows margin % from basis points, and a dash when there is no revenue', async () => {
    asUser('owner');
    const row = { projectId: PROJECT.id, projectCode: 'P001', projectName: 'Shivaji Nagar Villa', costs: [{ code: '5100', name: 'Materials', paise: 700000 }], totalCostPaise: 700000 };
    server.use(
      http.get('/api/reports/project-cost', () =>
        HttpResponse.json({
          from: '2026-04-01',
          to: '2026-12-11',
          projects: [
            { ...row, revenuePaise: 1000000, marginPaise: 300000, marginBps: 3000 },
            { ...row, projectId: 'other', projectCode: 'P002', projectName: 'No sales', revenuePaise: 0, marginPaise: -700000, marginBps: null },
          ],
        }),
      ),
    );
    renderApp('/reports?tab=project');
    expect(await screen.findByText('Margin %: 30.00%')).toBeTruthy();
    expect(screen.getByText('Margin %: —')).toBeTruthy();
  });

  it('defaults the GST month to last month and shows utilisation and net payable', async () => {
    asUser('owner');
    let month: string | null = null;
    const side = { rows: [{ gstBps: 1800, head: 'cgst', taxablePaise: 1000000, taxPaise: 90000 }], totals: { cgst: 90000, sgst: 90000, igst: 0 } };
    server.use(
      http.get('/api/reports/gst-summary', ({ request }) => {
        month = new URL(request.url).searchParams.get('month');
        return HttpResponse.json({
          month,
          output: side,
          input: side,
          utilisation: [{ from: 'igst', to: 'cgst', paise: 1234 }],
          netPayable: { cgst: 11100, sgst: 0, igst: 0 },
          carryForward: { cgst: 0, sgst: 0, igst: 555 },
        });
      }),
    );
    renderApp('/reports?tab=gst');
    const net = await screen.findByRole('region', { name: 'Net payable' });
    expect(within(net).getByText('₹111.00')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Carry forward' })).getByText('₹5.55')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Utilisation' })).getByText('₹12.34')).toBeTruthy();
    expect(month).toBe(previousMonth(rangeOf({}).to));
  });
});

describe('Invoice reversal period differences', () => {
  const summary = {
    month: '2026-12',
    output: { rows: [{ gstBps: 1800, head: 'cgst', taxablePaise: 1000000, taxPaise: 90000 }], totals: { cgst: 90000, sgst: 90000, igst: 0 } },
    input: { rows: [], totals: { cgst: 0, sgst: 0, igst: 0 } }, utilisation: [],
    netPayable: { cgst: 11100, sgst: 0, igst: 0 }, carryForward: { cgst: 0, sgst: 0, igst: 555 },
  };
  const invoiceReversals = [
    { invoiceId: 'fictional-december', docNo: 'INV/26-27/00041', invoiceDate: '2026-12-05', reversalDate: '2027-01-03', cgstPaise: 90000, sgstPaise: 90000, igstPaise: 0 },
    { invoiceId: 'fictional-november', docNo: 'INV/26-27/00019', invoiceDate: '2026-11-10', reversalDate: '2026-12-02', cgstPaise: -12345, sgstPaise: -12345, igstPaise: -450500 },
  ];

  it('shows invoice and reversal dates with signed tax movements, keeping posted summary totals separate', async () => {
    asUser('accountant');
    server.use(http.get('/api/reports/gst-summary', () => HttpResponse.json({ ...summary, invoiceReversals })));
    renderApp('/reports?tab=gst&month=2026-12');
    const differences = await screen.findByRole('region', { name: 'Invoice reversal period differences' });
    expect(within(differences).getByText(/cancelled in a different month/)).toBeTruthy();
    expect(within(differences).getByText(/entries remain in the ledger/)).toBeTruthy();
    expect(within(differences).getByText(/separate from the posted GST summary/)).toBeTruthy();
    const positive = within(differences).getByRole('article', { name: 'INV/26-27/00041' });
    expect(within(positive).getByText('5 Dec 2026')).toBeTruthy();
    expect(within(positive).getByText('3 Jan 2027')).toBeTruthy();
    expect(within(positive).getAllByText('+₹900.00')).toHaveLength(2);
    expect(within(positive).getByText('₹0.00')).toBeTruthy();
    const negative = within(differences).getByRole('article', { name: 'INV/26-27/00019' });
    expect(within(negative).getByText('10 Nov 2026')).toBeTruthy();
    expect(within(negative).getByText('2 Dec 2026')).toBeTruthy();
    expect(within(negative).getAllByText('−₹123.45')).toHaveLength(2);
    expect(within(negative).getByText('−₹4,505.00')).toBeTruthy();
    for (const row of [positive, negative]) for (const head of ['CGST', 'SGST', 'IGST']) expect(within(row).getByText(head)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Net payable' })).getByText('₹111.00')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Carry forward' })).getByText('₹5.55')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Output tax (sales)' })).getByText('₹1,800.00')).toBeTruthy();
  });

  it.each([{ label: 'absent', rows: undefined }, { label: 'empty', rows: [] }])('keeps the existing summary alone when differences are $label', async ({ rows }) => {
    asUser('owner');
    server.use(http.get('/api/reports/gst-summary', () => HttpResponse.json({ ...summary, ...(rows ? { invoiceReversals: rows } : {}) })));
    renderApp('/reports?tab=gst&month=2026-12');
    await screen.findByRole('region', { name: 'Net payable' });
    expect(screen.queryByRole('region', { name: 'Invoice reversal period differences' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Download CSV' })).toHaveLength(1);
  });

  it('downloads a separate authenticated differences CSV for the selected month and keeps the summary CSV URL', async () => {
    asUser('accountant');
    const calls: { path: string; month: string | null; format: string | null; auth: string | null }[] = [];
    const csv = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      calls.push({ path: url.pathname, month: url.searchParams.get('month'), format: url.searchParams.get('format'), auth: request.headers.get('authorization') });
      return new HttpResponse('Invoice,Invoice date,Reversal date,CGST,SGST,IGST\r\n', { headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="invoice-reversals-2026-12.csv"' } });
    };
    server.use(
      http.get('/api/reports/gst-summary', ({ request }) => new URL(request.url).searchParams.has('format') ? csv({ request }) : HttpResponse.json({ ...summary, invoiceReversals })),
      http.get('/api/reports/invoice-reversals', csv),
    );
    URL.createObjectURL = vi.fn(() => 'blob:reversals'); URL.revokeObjectURL = vi.fn();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
    renderApp('/reports?tab=gst&month=2026-12');
    const differences = await screen.findByRole('region', { name: 'Invoice reversal period differences' });
    await userEvent.click(within(differences).getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(saved).toEqual(['invoice-reversals-2026-12.csv']));
    expect(calls).toEqual([{ path: '/api/reports/invoice-reversals', month: '2026-12', format: 'csv', auth: 'Bearer tok' }]);
    const summaryDownload = screen.getAllByRole('button', { name: 'Download CSV' }).find(button => !differences.contains(button))!;
    await userEvent.click(summaryDownload);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ path: '/api/reports/gst-summary', month: '2026-12', format: 'csv' });
  });
});

describe('access and helpers', () => {
  it('keeps a supervisor out of Reports', async () => {
    asUser('supervisor');
    server.use(http.get('/api/projects/:id/attendance', () => HttpResponse.json({ labourers: [] })));
    renderApp('/reports');
    await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Reports' })).toBeNull());
  });

  it('formats balances, margins and ranges', () => {
    expect(drCr(120000)).toBe('₹1,200.00 Dr');
    expect(drCr(-50000)).toBe('₹500.00 Cr');
    expect(drCr(0)).toBe('₹0.00');
    expect(marginPct(1234)).toBe('12.34%');
    expect(marginPct(null)).toBe('—');
    expect(fyStart('2027-03-31')).toBe('2026-04-01');
    expect(fyStart('2026-04-01')).toBe('2026-04-01');
    expect(previousMonth('2027-01-15')).toBe('2026-12');
    expect(quickRanges('2026-12-11').map((q) => q.range)).toEqual([
      { from: '2026-12-01', to: '2026-12-11' },
      { from: '2026-11-01', to: '2026-11-30' },
      { from: '2026-04-01', to: '2026-12-11' },
    ]);
  });
});
