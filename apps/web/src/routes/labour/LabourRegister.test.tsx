import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnceOnPage, renderApp } from '../../test-utils';

// Pass 10, 3.7 (research L1): the register of wages and attendance per labourer, and its print.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const row = {
  partyId: '00000000-0000-4000-8000-000000000501', name: 'Ramesh (fictional)', sites: [PROJECT.code], days: '25', otHours: '0',
  earnedPaise: 2_000_000, advancesPaise: 50_000, kharchiPaise: 20_000, paidPaise: 1_000_000, balancePaise: 930_000,
};
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/labour/register', ({ request }) => {
      const u = new URL(request.url);
      return HttpResponse.json({ from: u.searchParams.get('from'), to: u.searchParams.get('to'), projectId: null, rows: [row] });
    }),
  );
});

it('one row per labourer with the CA note', async () => {
  renderApp('/labour/register');
  const table = await screen.findByRole('table', { name: 'Labour register' });
  expect(await within(table).findByText('Ramesh (fictional)')).toBeTruthy();
  expect(within(table).getAllByText('₹9,300.00').length).toBeGreaterThan(0);
  expect(screen.getByText('Working register. Which statutory registers apply to the firm: CA to confirm.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Register' })).toBeTruthy();
  expectEachMessageOnceOnPage();
});

it('prints the period', async () => {
  renderApp('/labour/register/print?from=2026-01-01&to=2026-01-31');
  const sheet = await screen.findByRole('article', { name: 'Labour register' });
  expect(await within(sheet).findByText('Ramesh (fictional)')).toBeTruthy();
  expect(within(sheet).getByText('Working register. Which statutory registers apply to the firm: CA to confirm.')).toBeTruthy();
  expect(within(sheet).getAllByText('25')).toHaveLength(2);
});
