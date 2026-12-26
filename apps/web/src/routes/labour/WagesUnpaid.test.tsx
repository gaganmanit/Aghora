import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnceOnPage, renderApp } from '../../test-utils';

// Pass 10, 3.8 (research L2): the balances screen names the time limit for paying wages.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const ramu = { id: '00000000-0000-4000-8000-000000000601', type: 'labour', name: 'Ramu (fictional)', active: true, trade: null };
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json([ramu])),
    http.get(`/api/labour/${ramu.id}/balance`, () => HttpResponse.json({ wagesPostedPaise: 200_000, paidPaise: 0, advancesPaise: 0, balancePaise: 200_000 })),
  );
});

it('balances name the time limit, for the CA to confirm', async () => {
  renderApp('/labour/balances');
  expect(await screen.findByText(/Code on Wages 2019, section 17\. CA to confirm\./)).toBeTruthy();
  expectEachMessageOnceOnPage();
});
