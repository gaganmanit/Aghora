import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

/** Pass 12, 3.5: one tap sets the work (the job's trade task) for the whole gang. Fictional names. */
const today = todayIst();
const ramesh = { ...PARTIES.labour, trade: 'Mason', dailyRatePaise: 80000 };
const suresh = { ...PARTIES.labour, id: newId(), name: 'Suresh', trade: 'Helper', dailyRatePaise: 60000 };
const dinesh = { ...PARTIES.labour, id: newId(), name: 'Dinesh', trade: 'Helper', dailyRatePaise: 60000 };
const painting = { id: newId(), projectId: PROJECT.id, code: null, name: 'Painting', trade: 'PAINT', active: true, createdAt: '2026-12-01T05:00:00Z', labourDays: '0.0', lastWorked: null };
const flooring = { id: newId(), projectId: PROJECT.id, code: null, name: 'Flooring', trade: 'FLOOR', active: true, createdAt: '2026-12-01T05:00:00Z', labourDays: '0.0', lastWorked: null };

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
const puts: unknown[] = [];
beforeEach(() => {
  puts.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('supervisor'))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get(`/api/projects/${PROJECT.id}/tasks`, () => HttpResponse.json([painting, flooring])),
    http.get('/api/projects/:project/attendance/:date/day', () => HttpResponse.json({ day: null })),
    http.get('/api/parties', () => HttpResponse.json([ramesh, suresh, dinesh])),
    http.get(`/api/projects/${PROJECT.id}/attendance`, () => HttpResponse.json({ projectId: PROJECT.id, from: today, to: today, labourers: [] })),
    http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, async ({ request }) => {
      puts.push(await request.json());
      return HttpResponse.json({ projectId: PROJECT.id, date: today, entries: [], outsideGeofence: [], distanceM: null });
    }),
  );
});

it('one tap sets the task on every row', async () => {
  renderApp('/labour');
  await userEvent.click(await screen.findByRole('button', { name: 'Ramesh present' }));
  await userEvent.click(screen.getByRole('button', { name: 'Suresh half day' }));
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Set work for all' }), painting.id);
  expect((screen.getByRole('combobox', { name: 'Ramesh task' }) as HTMLSelectElement).value).toBe(painting.id);
  expect((screen.getByRole('combobox', { name: 'Suresh task' }) as HTMLSelectElement).value).toBe(painting.id);
  // A row marked after the tap takes the same work.
  await userEvent.click(screen.getByRole('button', { name: 'Dinesh present' }));
  expect((screen.getByRole('combobox', { name: 'Dinesh task' }) as HTMLSelectElement).value).toBe(painting.id);
  // One row can still change on its own.
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Dinesh task' }), flooring.id);
  await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
  await waitFor(() => expect(puts).toHaveLength(1));
  const entries = (puts[0] as { entries: { partyId: string; taskId: string | null }[] }).entries;
  expect(entries.find((e) => e.partyId === ramesh.id)?.taskId).toBe(painting.id);
  expect(entries.find((e) => e.partyId === suresh.id)?.taskId).toBe(painting.id);
  expect(entries.find((e) => e.partyId === dinesh.id)?.taskId).toBe(flooring.id);
});
