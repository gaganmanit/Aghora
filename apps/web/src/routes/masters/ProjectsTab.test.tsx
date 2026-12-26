import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';

/** Pass 12, 4.8: the projects tab asks for live projects; closed ones wait for Show closed. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const OLD = { ...PROJECT, id: '7a1d2c1e-6a43-4b8e-9d55-0c3f0d2a9b11', code: 'P-OLD', name: 'Old fictional repaint', status: 'closed' };

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/project-setup', () => HttpResponse.json([])),
    http.get('/api/projects', ({ request }) => {
      const status = new URL(request.url).searchParams.get('status');
      return HttpResponse.json([PROJECT, OLD].filter((p) => !status || p.status === status));
    }),
  );
});

it('closed projects are hidden until Show closed', async () => {
  renderApp('/masters');
  expect(await screen.findByText(PROJECT.name)).toBeTruthy();
  expect(screen.queryByText(OLD.name)).toBeNull();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Show closed' }));
  expect(await screen.findByText(OLD.name)).toBeTruthy();
  expect(screen.getByText(PROJECT.name)).toBeTruthy();
});
