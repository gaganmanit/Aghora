import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TDS_2025_NOTE } from '@aghora/shared';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';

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

describe('TDS sections under the Income-tax Act 2025', () => {
  it('the TDS register says the section mapping is for the CA to confirm', async () => {
    server.use(
      http.get('/api/reports/tds-register', () =>
        HttpResponse.json({
          fy: '26-27', today: '2026-12-08',
          months: [{ month: '2026-11', section: '194C-IND', deductedPaise: 150_000, depositedPaise: 0, shortPaise: 150_000, dueOn: '2026-12-07', status: 'overdue' }],
          parties: [],
        }),
      ),
    );
    renderApp('/reports?tab=tds&fy=26-27');
    await screen.findByRole('table', { name: 'TDS by month' });
    expect(screen.getByText(TDS_2025_NOTE)).toBeTruthy();
  });
});
