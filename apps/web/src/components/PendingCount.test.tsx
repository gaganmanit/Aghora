import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../api';
import { newId, PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp } from '../test-utils';

/** Pass 9, 3.7: the accountant approves checked site cash, so the Approvals menu item shows the count. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const waiting = {
  docType: 'site_cash', id: newId(), docNo: null, date: '2026-12-05', status: 'verified', amountPaise: 12_000, projectId: PROJECT.id, projectCode: PROJECT.code,
  party: null, narration: 'Fictional diesel for the mixer', createdBy: newId(), createdByName: 'Fictional Supervisor', createdAt: '2026-12-05T06:00:00.000Z', attachments: [],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('pending count', () => {
  it('accountant sees the count', async () => {
    let asked = 0;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
      http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/approvals/inbox', () => {
        asked++;
        return HttpResponse.json([waiting]);
      }),
      http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    );
    renderApp('/approvals');
    await waitFor(() => expect(asked).toBeGreaterThan(0));
    const link = (await screen.findAllByRole('link', { name: /Approvals/ }))[0]!;
    await waitFor(() => expect(within(link).getByText('1')).toBeTruthy());
    // The Approvals page lists it for the accountant.
    expect(await screen.findByText(/1 document worth ₹120 waiting for you/)).toBeTruthy();
  });
});
