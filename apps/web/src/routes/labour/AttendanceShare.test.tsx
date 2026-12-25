import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

/** Pass 12, 3.4: half a day on each of two jobs, at 390 px. Fictional names. */
const today = todayIst();
const ramesh = { ...PARTIES.labour, trade: 'Mason', dailyRatePaise: 80000 };
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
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
    http.get('/api/projects/:project/tasks', () => HttpResponse.json([])),
    http.get('/api/projects/:project/attendance/:date/day', () => HttpResponse.json({ day: null })),
    http.get('/api/parties', () => HttpResponse.json([ramesh])),
  );
});

it('marking H where the labourer has H elsewhere says paid once there', async () => {
  let grid = { projectId: PROJECT.id, from: today, to: today, labourers: [] as unknown[] };
  server.use(
    http.get(`/api/projects/${PROJECT.id}/attendance`, () => HttpResponse.json(grid)),
    http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, () => {
      grid = { ...grid, labourers: [{ partyId: ramesh.id, name: ramesh.name, days: { [today]: { status: 'H', otHours: '0', outsideGeofence: false, locked: true, paidOn: { projectId: 'a', projectCode: 'JOB-A' } } } }] };
      return HttpResponse.json({
        projectId: PROJECT.id, date: today, entries: [{ partyId: ramesh.id, status: 'H', otHours: '0.0' }], outsideGeofence: [], distanceM: null,
        shared: [{ partyId: ramesh.id, paidOnProjectId: 'a', paidOnProjectCode: 'JOB-A', message: 'Half here and half on JOB-A: paid once on JOB-A' }],
      });
    }),
  );
  const { container } = renderApp('/labour');
  await userEvent.click(await screen.findByRole('button', { name: 'Ramesh half day' }));
  await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
  const list = await screen.findByRole('list', { name: 'Half days on two jobs' });
  expect(within(list).getByText('Ramesh: Half here and half on JOB-A: paid once on JOB-A')).toBeTruthy();
  await waitFor(() => expect(screen.getByText('H (paid on JOB-A)')).toBeTruthy());
  expect(screen.queryByText(/On wage sheet/)).toBeNull();
  expectEachMessageOnce(container);
});

it('a full day elsewhere is refused, said once', async () => {
  server.use(
    http.get(`/api/projects/${PROJECT.id}/attendance`, () => HttpResponse.json({ projectId: PROJECT.id, from: today, to: today, labourers: [] })),
    http.put(`/api/projects/${PROJECT.id}/attendance/${today}`, () =>
      HttpResponse.json({ code: 'ATTENDANCE_MORE_THAN_A_DAY', message: ERROR_MESSAGES.ATTENDANCE_MORE_THAN_A_DAY('Ramesh', 'JOB-A', today) }, { status: 409 }),
    ),
  );
  const { container } = renderApp('/labour');
  await userEvent.click(await screen.findByRole('button', { name: 'Ramesh half day' }));
  await userEvent.click(screen.getByRole('button', { name: /Save attendance/ }));
  expect(await screen.findByText(`Ramesh already has a full day on JOB-A for ${today}.`)).toBeTruthy();
  expectEachMessageOnce(container);
});

it('the first job shows the half on the other job', async () => {
  server.use(
    http.get(`/api/projects/${PROJECT.id}/attendance`, () =>
      HttpResponse.json({ projectId: PROJECT.id, from: today, to: today, labourers: [{ partyId: ramesh.id, name: ramesh.name, days: { [today]: { status: 'P', otHours: '0', outsideGeofence: false, locked: false, halfOn: { projectId: 'b', projectCode: 'JOB-B' } } } }] }),
    ),
  );
  renderApp('/labour');
  expect(await screen.findByText('P (half on JOB-B)')).toBeTruthy();
});
