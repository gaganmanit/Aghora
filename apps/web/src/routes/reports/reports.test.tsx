import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { makeRouter } from '../../router';
import { drCr, fyStart, marginPct, previousMonth, quickRanges, rangeOf } from './params';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
});
afterAll(() => server.close());

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'tok', refreshToken: 'r' });
});

function asUser(role: Parameters<typeof user>[0]) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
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
    // No debit notes this month: no section for them.
    expect(screen.queryByRole('region', { name: 'Less: debit notes' })).toBeNull();
  });

  it('shows the input credit given back on debit notes, already taken off input', async () => {
    asUser('owner');
    const side = { rows: [{ gstBps: 1800, head: 'cgst', taxablePaise: 1000000, taxPaise: 90000 }], totals: { cgst: 90000, sgst: 90000, igst: 0 } };
    server.use(
      http.get('/api/reports/gst-summary', () =>
        HttpResponse.json({
          month: '2026-11', output: side, input: side,
          debitNotes: { rows: [{ gstBps: 1800, head: 'cgst', taxablePaise: 200000, taxPaise: 36000 }], totals: { cgst: 36000, sgst: 36000, igst: 0 } },
          utilisation: [], netPayable: { cgst: 0, sgst: 0, igst: 0 }, carryForward: { cgst: 0, sgst: 0, igst: 0 },
        }),
      ),
    );
    renderApp('/reports?tab=gst&month=2026-11');
    const dn = await screen.findByRole('region', { name: 'Less: debit notes' });
    expect(within(dn).getByText('₹360.00')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Input tax credit (purchases, less debit notes)' })).toBeTruthy();
  });
});

describe('GST reversal period differences', () => {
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

  const inputReversals = [
    { sourceType: 'purchase_bill', billId: 'original-bill', docNo: 'PB/26-27/00007', projectName: 'Lake view', projectId: 'p1',
      postingDate: '2026-11-29', reversalDate: '2026-12-01', postingEntryId: 'purchase-entry', reversalEntryId: 'purchase-offset',
      cgstPaise: 0, sgstPaise: 0, igstPaise: -63099 },
    { sourceType: 'ra_bill', billId: 'original-ra', docNo: 'RA/26-27/00008', projectName: null, projectId: null,
      postingDate: '2026-12-02', reversalDate: '2027-01-03', postingEntryId: 'ra-entry', reversalEntryId: 'ra-offset',
      cgstPaise: 90000, sgstPaise: 90000, igstPaise: 0 },
  ];

  it.each([true, false])('refreshes GST on focus and blocks every CSV while checking changed bills, with comparison rows %s', async comparisons => {
    asUser('accountant');
    let reads = 0;
    let release = () => {};
    const pending = new Promise<void>(resolve => { release = resolve; });
    server.use(http.get('/api/reports/gst-summary', async () => {
      reads++;
      if (reads === 1) return HttpResponse.json({ ...summary, ...(comparisons ? { invoiceReversals, inputReversals } : {}) });
      await pending;
      return HttpResponse.json({ ...summary,
        input: { rows: [], totals: { cgst: 0, sgst: 0, igst: 0 } },
        ...(comparisons ? {
          invoiceReversals: [invoiceReversals[1]],
          inputReversals: [{ ...inputReversals[1], docNo: 'RA/26-27/00009', billId: 'cancelled-in-other-tab', cgstPaise: -90000, sgstPaise: -90000 }],
        } : {}),
      });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
    const router = makeRouter(client, createMemoryHistory({ initialEntries: ['/reports?tab=gst&month=2026-12'] }));
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    await screen.findByRole('region', { name: 'Net payable' });
    expect(screen.getAllByRole('button', { name: 'Download CSV' })).toHaveLength(comparisons ? 3 : 1);
    expect(screen.getAllByRole('button', { name: 'Download CSV' }).every(button => !button.hasAttribute('disabled'))).toBe(true);
    try {
      await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(screen.getAllByRole('button', { name: 'Download CSV' }).every(button => button.hasAttribute('disabled'))).toBe(true));
      expect(screen.getByRole('status').textContent).toContain('Refreshing');
    } finally { release(); }
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Download CSV' }).every(button => !button.hasAttribute('disabled'))).toBe(true));
    if (comparisons) {
      const section = within(await screen.findByRole('region', { name: 'Input tax reversal period differences' }));
      expect(section.getByRole('link', { name: 'RA/26-27/00009' }).getAttribute('href')).toBe('/ra-bills/cancelled-in-other-tab');
      expect(section.getAllByText('−₹900.00')).toHaveLength(2);
      expect(section.queryByText('PB/26-27/00007')).toBeNull();
      expect(screen.queryByRole('article', { name: 'INV/26-27/00041' })).toBeNull();
    } else {
      expect(screen.queryByRole('region', { name: 'Input tax reversal period differences' })).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Download CSV' })).toHaveLength(1);
    }
    client.clear();
  });

  it('keeps supplier and contractor journal movements separate and links the exact cancelled bills', async () => {
    asUser('manager');
    server.use(http.get('/api/reports/gst-summary', () => HttpResponse.json({ ...summary, invoiceReversals, inputReversals })));
    renderApp('/reports?tab=gst&month=2026-12');
    const section = within(await screen.findByRole('region', { name: 'Input tax reversal period differences' }));
    expect(section.getByText(/December 2026/)).toBeTruthy();
    const purchase = within(section.getByRole('article', { name: 'PB/26-27/00007' }));
    expect(purchase.getByText('Supplier bill')).toBeTruthy();
    expect(purchase.getByText('Lake view')).toBeTruthy();
    expect(purchase.getByRole('link', { name: 'PB/26-27/00007' }).getAttribute('href')).toBe('/bills/original-bill');
    expect(purchase.getByText('29 Nov 2026')).toBeTruthy();
    expect(purchase.getByText('1 Dec 2026')).toBeTruthy();
    expect(purchase.getByText('−₹630.99')).toBeTruthy();
    expect(purchase.getAllByText('₹0.00')).toHaveLength(2);
    await userEvent.click(purchase.getByText('Journal references'));
    expect(purchase.getByText('purchase-entry')).toBeTruthy();
    expect(purchase.getByText('purchase-offset')).toBeTruthy();
    const ra = within(section.getByRole('article', { name: 'RA/26-27/00008' }));
    expect(ra.getByText('Contractor RA bill')).toBeTruthy();
    expect(ra.getByRole('link', { name: 'RA/26-27/00008' }).getAttribute('href')).toBe('/ra-bills/original-ra');
    expect(ra.getAllByText('+₹900.00')).toHaveLength(2);
    expect(ra.queryByText('Lake view')).toBeNull();
    expect(screen.getByRole('region', { name: 'Invoice reversal period differences' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Net payable' })).getByText('₹111.00')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Download CSV' })).toHaveLength(3);
  });

  it('retries a failed input comparison CSV without exporting the summary or losing the displayed bill', async () => {
    asUser('accountant');
    const requests: string[] = [];
    const saved: string[] = [];
    server.use(
      http.get('/api/reports/gst-summary', () => HttpResponse.json({ ...summary, inputReversals })),
      http.get('/api/reports/input-reversals', ({ request }) => {
        requests.push(new URL(request.url).search + ' ' + request.headers.get('authorization'));
        if (requests.length === 1) return HttpResponse.json({ message: 'Try again' }, { status: 503 });
        return new HttpResponse('Month,Source\r\n', { headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="input-reversals-2026-12.csv"' } });
      }),
    );
    URL.createObjectURL = vi.fn(() => 'blob:input'); URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
    renderApp('/reports?tab=gst&month=2026-12');
    const section = within(await screen.findByRole('region', { name: 'Input tax reversal period differences' }));
    const download = () => section.getByRole('button', { name: 'Download CSV' });
    await userEvent.click(download());
    await waitFor(() => expect(requests).toHaveLength(1));
    await waitFor(() => expect(download().hasAttribute('disabled')).toBe(false));
    expect(saved).toEqual([]);
    expect(section.getByRole('link', { name: 'PB/26-27/00007' })).toBeTruthy();
    await userEvent.click(download());
    await waitFor(() => expect(saved).toEqual(['input-reversals-2026-12.csv']));
    expect(requests).toEqual(Array(2).fill('?month=2026-12&format=csv Bearer tok'));
  });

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
    server.use(http.get('/api/reports/gst-summary', () => HttpResponse.json({ ...summary, ...(rows ? { invoiceReversals: rows, inputReversals: rows } : {}) })));
    renderApp('/reports?tab=gst&month=2026-12');
    await screen.findByRole('region', { name: 'Net payable' });
    expect(screen.queryByRole('region', { name: 'Invoice reversal period differences' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Input tax reversal period differences' })).toBeNull();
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

// Code check 14 Dec, M-5: retention held without a project or contractor needs a visible,
// approved correction path rather than a silent data change.
describe('Retention to tag', () => {
  it('lists untagged retention and prepares a draft journal that moves it to a contractor', async () => {
    asUser('accountant');
    const retentionId = 'a0000000-0000-4000-8000-000000002150';
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/reports/retention-untagged', () => HttpResponse.json({ accountId: retentionId, rows: [
        { projectId: null, projectCode: null, projectName: null, partyId: null, partyName: null, heldPaise: 30000, firstDate: '2026-04-01', lastDate: '2026-04-01' },
      ] })),
      http.post('/api/vouchers', async ({ request }) => {
        body = await request.json() as Record<string, unknown>;
        return HttpResponse.json({ id: 'b0000000-0000-4000-8000-000000000001' }, { status: 201 });
      }),
      http.get('/api/vouchers/:id', () => HttpResponse.json({ status: 404 }, { status: 404 })),
    );
    renderApp('/reports?tab=retention');
    expect(await screen.findByText('No project · No contractor')).toBeTruthy();
    expect(screen.getByText('₹300.00')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Move to a contractor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move retention to a contractor' });
    const prepare = within(dialog).getByRole('button', { name: 'Prepare journal' });
    expect(prepare).toHaveProperty('disabled', true);
    await userEvent.selectOptions(within(dialog).getByLabelText('Project'), PROJECT.id);
    await userEvent.selectOptions(within(dialog).getByLabelText('Contractor'), PARTIES.contractor.id);
    expect(within(dialog).getByText(/This prepares a draft journal voucher/)).toBeTruthy();
    await userEvent.click(prepare);
    await waitFor(() => expect(body).toBeDefined());
    expect(body).toMatchObject({ type: 'journal', lines: [
      { accountId: retentionId, debitPaise: 30000 },
      { accountId: retentionId, projectId: PROJECT.id, partyId: PARTIES.contractor.id, creditPaise: 30000 },
    ] });
    expect(body).not.toHaveProperty('projectId');
    expect((body!.lines as object[])[0]).not.toHaveProperty('projectId');
  });

  it('shows the list read-only to a role that cannot create vouchers', async () => {
    asUser('manager');
    server.use(http.get('/api/reports/retention-untagged', () => HttpResponse.json({ accountId: 'x', rows: [
      { projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, partyId: null, partyName: null, heldPaise: 5000, firstDate: '2026-04-01', lastDate: '2026-05-01' },
    ] })));
    renderApp('/reports?tab=retention');
    expect(await screen.findByText(`${PROJECT.code} ${PROJECT.name} · No contractor`)).toBeTruthy();
  });
});
