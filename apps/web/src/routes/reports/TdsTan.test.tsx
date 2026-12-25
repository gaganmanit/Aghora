import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TAN_MISSING, TDS_2025_NOTE, TDS_SECTION_393_NOTE } from '@aghora/shared';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 11, 1.3: the TDS screens show the firm's TAN, or ask for it once. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const register = (tan: string | null) => ({
  fy: '26-27',
  tan,
  today: '2026-12-08',
  months: [{ month: '2026-11', section: '194C-IND', deductedPaise: 150_000, depositedPaise: 0, shortPaise: 150_000, dueOn: '2026-12-07', status: 'overdue' }],
  parties: [],
});
const quarter = (tan: string | null) => ({
  fy: '26-27',
  tan,
  quarter: 3,
  from: '2026-10-01',
  to: '2026-12-31',
  dueOn: '2027-01-31',
  note: 'The quarter working. CA to confirm.',
  deductions: [{ section: '194C-IND', partyId: 'p1', deductee: 'Mohan Masonry (fictional)', pan: 'ABCPM1234K', note: null, date: '2026-11-15', amountCreditedPaise: 10_000_000, tdsPaise: 100_000, rateBps: 100, document: 'RA/26-27/00001' }],
  challans: [{ month: '2026-11', depositedPaise: 100_000, challan: { date: '2026-12-07', reference: '0510308-07122026-00042' } }],
});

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

describe('TAN on the TDS screens', () => {
  it('no TAN asks for it once', async () => {
    server.use(http.get('/api/reports/tds-register', () => HttpResponse.json(register(null))));
    renderApp('/reports?tab=tds&fy=26-27');
    await screen.findByRole('table', { name: 'TDS by month' });
    expect(screen.getAllByText(TAN_MISSING)).toHaveLength(1);
    expect(screen.getByText(TDS_2025_NOTE)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('the TAN shows on the register', async () => {
    server.use(http.get('/api/reports/tds-register', () => HttpResponse.json(register('BPLA12345C'))));
    renderApp('/reports?tab=tds&fy=26-27');
    await screen.findByRole('table', { name: 'TDS by month' });
    expect(screen.getByText('TAN BPLA12345C')).toBeTruthy();
    expect(screen.queryByText(TAN_MISSING)).toBeNull();
  });

  it('the quarter working asks for the TAN, and keeps the section 393 note', async () => {
    server.use(http.get('/api/reports/tds-quarter', () => HttpResponse.json(quarter(null))));
    renderApp('/reports?tab=tds&fy=26-27&quarter=3');
    await screen.findByRole('table', { name: 'TDS deductions in the quarter' });
    expect(screen.getAllByText(TAN_MISSING)).toHaveLength(1);
    expect(screen.getByText(TDS_SECTION_393_NOTE)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });
});
