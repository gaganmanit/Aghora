import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { BANK_ACCOUNTS, BOOK_LINES, BRS } from '../streamd.fixtures';

/** Pass 10, 1.11: the bank reconciliation statement as a CSV for the CA, beside Print. */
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
  globalThis.URL.createObjectURL ??= () => 'blob:preview';
  globalThis.URL.revokeObjectURL ??= () => undefined;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/bank/accounts', () => HttpResponse.json(BANK_ACCOUNTS)),
    http.get('/api/bank/lines', () => HttpResponse.json([])),
    http.get('/api/bank/book-lines', () => HttpResponse.json(BOOK_LINES)),
    http.get('/api/bank/statements', () => HttpResponse.json([])),
    http.get('/api/accounts', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json([])),
  );
});

describe('bank reconciliation CSV', () => {
  it('CSV beside Print downloads the statement as on the date', async () => {
    const asked: string[] = [];
    server.use(
      http.get('/api/bank/reconciliation', ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get('format') !== 'csv') return HttpResponse.json(BRS);
        asked.push(url.search);
        return new HttpResponse('section,date,entry,particulars,amount\r\n', { headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="bank-reconciliation-1121-2026-12-24.csv"' } });
      }),
    );
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    const { container } = renderApp('/bank-reco');
    await userEvent.click(await screen.findByRole('tab', { name: 'Reconciliation statement' }));
    await screen.findByRole('button', { name: 'Print' });
    await userEvent.click(await screen.findByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(saved).toEqual(['bank-reconciliation-1121-2026-12-24.csv']));
    expect(asked[0]).toMatch(/accountId=.*&asOf=\d{4}-\d{2}-\d{2}&format=csv/);
    expectEachMessageOnce(container);
  });
});
