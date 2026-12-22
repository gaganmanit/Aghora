import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

vi.mock('../../geolocation', () => ({ currentPosition: async () => ({}) }));
const server = setupServer(),
  other = { ...PROJECT, id: newId(), code: 'TWR', name: 'Fictional tower site' },
  today = todayIst();
const yesterday = (() => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
})();
let me = user('owner'),
  reads: string[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  me = user('owner');
  reads = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT, other])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/parties', () => HttpResponse.json([PARTIES.labour])),
    http.get('/api/projects/:id/attendance/:date/day', () => HttpResponse.json({ day: null })),
    http.get('/api/projects/:id/tasks', () => HttpResponse.json([])),
    http.get('/api/projects/:id/task-costs', ({ params }) => HttpResponse.json({ projectId: params.id, from: today, to: today, tasks: [], totalPaise: 0 })),
    http.get('/api/projects/:id/attendance', ({ params, request }) => {
      const from = new URL(request.url).searchParams.get('from');
      reads.push(`${params.id}/${from}`);
      return HttpResponse.json({ projectId: params.id, from, to: from, labourers: [] });
    }),
  );
});

const project = () => screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement;
const date = () => screen.getByLabelText('Date') as HTMLInputElement;

it('opens the site and day named in the link', async () => {
  renderApp(`/labour?projectId=${other.id}&date=${yesterday}`);
  await waitFor(() => expect(project().value).toBe(other.id));
  expect(date().value).toBe(yesterday);
  await waitFor(() => expect(reads).toContain(`${other.id}/${yesterday}`));
});

it('ignores a site the supervisor is not assigned to, and a future day', async () => {
  me = { ...user('supervisor'), projectIds: [PROJECT.id] };
  server.use(http.get('/api/projects', () => HttpResponse.json([PROJECT])));
  renderApp(`/labour?projectId=${other.id}&date=2999-01-01`);
  await waitFor(() => expect(project().value).toBe(PROJECT.id));
  expect(date().value).toBe(today);
});
