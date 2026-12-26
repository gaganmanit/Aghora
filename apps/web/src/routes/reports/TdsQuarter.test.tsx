import { TDS_SECTION_393_NOTE } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 9, 1.4 and 1.2: the TDS quarter working and the month's cash above the limits. */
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

describe('TDS quarter', () => {
  it('lists the deductions and challans, marks no PAN and a missing challan, and says the notes once', async () => {
    server.use(
      http.get('/api/reports/tds-quarter', ({ request }) => {
        const u = new URL(request.url);
        expect(u.searchParams.get('fy')).toBe('26-27');
        expect(u.searchParams.get('quarter')).toBe('3');
        return HttpResponse.json({
          fy: '26-27', quarter: 3, from: '2026-10-01', to: '2026-12-31', dueOn: '2027-01-31',
          note: 'Form 26Q under the 1961 Act. CA to confirm the form under the 2025 Act.',
          deductions: [
            { section: '194C-IND', partyId: 'p1', deductee: 'Mohan Masonry (fictional)', pan: 'ABCPM1234K', note: null, date: '2026-11-15', amountCreditedPaise: 10_000_000, tdsPaise: 100_000, rateBps: 100, document: 'RA/26-27/00001' },
            { section: '194C-OTH', partyId: 'p2', deductee: 'Ram Civil Works', pan: null, note: 'PAN missing (higher TDS may apply)', date: '2026-12-10', amountCreditedPaise: 5_000_000, tdsPaise: 100_000, rateBps: 200, document: 'PB/26-27/00001' },
          ],
          challans: [
            { month: '2026-10', depositedPaise: 0, challan: null },
            { month: '2026-11', depositedPaise: 100_000, challan: { date: '2026-12-07', reference: '0510308-07122026-00042' } },
            { month: '2026-12', depositedPaise: 0, challan: null },
          ],
        });
      }),
    );
    const { container } = renderApp('/reports?tab=tds&fy=26-27&quarter=3');
    const table = await screen.findByRole('table', { name: 'TDS deductions in the quarter' });
    expect(within(table).getByText('Mohan Masonry (fictional)')).toBeTruthy();
    expect(within(table).getByText('PAN missing (higher TDS may apply)')).toBeTruthy();
    expect(within(table).getByText('194C contractor (individual or HUF)')).toBeTruthy();
    const challans = screen.getByRole('table', { name: 'Challans of the quarter' });
    expect(within(challans).getByText('0510308-07122026-00042')).toBeTruthy();
    expect(within(challans).getAllByText('Challan not recorded')).toHaveLength(2);
    expect(screen.getAllByText(TDS_SECTION_393_NOTE)).toHaveLength(1);
    expect(screen.getByText(/Form 26Q under the 1961 Act/)).toBeTruthy();
    expect(screen.getByText(/due 31 Jan 2027/)).toBeTruthy();
    expectEachMessageOnce(container);
  });
});

describe('Cash above the limits', () => {
  it('lists both kinds for the month with the CA note once', async () => {
    server.use(
      http.get('/api/reports/cash-limits', () =>
        HttpResponse.json({
          month: '2027-01', from: '2027-01-01', to: '2027-01-31', paymentLimitPaise: 1_000_000, receiptLimitPaise: 20_000_000,
          note: 'Section 40A(3) and 269ST of the 1961 Act. CA to confirm the 2025 Act sections and the Rule 6DD exceptions.',
          rows: [
            { kind: 'payment', label: 'Over ₹10,000 in cash', partyId: 'v', partyName: 'Shree Traders', date: '2027-01-12', totalPaise: 1_100_000, docNos: ['PV/26-27/00001', 'PV/26-27/00002'] },
            { kind: 'receipt', label: '₹2 lakh or more received in cash', partyId: 'c', partyName: 'Acme Homes', date: '2027-01-20', totalPaise: 20_000_000, docNos: ['RV/26-27/00001'] },
          ],
        }),
      ),
    );
    const { container } = renderApp('/reports?tab=cashlimits&month=2027-01');
    const table = await screen.findByRole('table', { name: 'Cash above the limits' });
    expect(within(table).getByText('Over ₹10,000 in cash')).toBeTruthy();
    expect(within(table).getByText('₹2 lakh or more received in cash')).toBeTruthy();
    expect(within(table).getByText('PV/26-27/00001, PV/26-27/00002')).toBeTruthy();
    expect(screen.getAllByText(/CA to confirm the 2025 Act sections/)).toHaveLength(1);
    expectEachMessageOnce(container);
  });
});
