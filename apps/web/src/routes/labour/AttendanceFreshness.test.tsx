import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { todayIst } from '../../workflow';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { expectEachMessageOnce } from '../../test-utils';
import { logout } from '../../api';
import { DPR_LISTS_KEY, DPR_SUMMARY_KEY, dprContextKey, dprKey, tasksKey } from '../site/types';

vi.mock('../../geolocation', () => ({ currentPosition: async () => ({}) }));
const server = setupServer(), staff = user('owner'), day = todayIst(), worker = PARTIES.labour;
let view: ReturnType<typeof render>;
let reads: number, taskReads: number, fail: boolean, saved: boolean;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); focusManager.setFocused(undefined); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' }); reads = 0; taskReads = 0; fail = false; saved = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json(staff)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/parties', () => HttpResponse.json([worker])),
    http.get('/api/projects/:id/attendance/:date/day', () => HttpResponse.json({ day: null })),
    http.get('/api/projects/:id/tasks', () => { taskReads++; return HttpResponse.json([]); }),
    http.get('/api/projects/:id/attendance', () => {
      reads++;
      if (fail) return HttpResponse.json({ code: 'OFFLINE', message: 'Attendance read interrupted' }, { status: 503 });
      return HttpResponse.json({ projectId: PROJECT.id, from: day, to: day, labourers: saved ? [{ partyId: worker.id, name: worker.name, days: { [day]: { status: 'P', otHours: '0.0', outsideGeofence: false, locked: false } } }] : [] });
    }),
    http.put('/api/projects/:id/attendance/:date', () => { saved = true; return HttpResponse.json({ entries: [{ partyId: worker.id, status: 'P', otHours: '0.0' }], outsideGeofence: [], distanceM: null }); }),
  );
});
function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })) {
  const router = makeRouter(client, createMemoryHistory({ initialEntries: ['/labour'] }));
  view = render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return client;
}
const focus = () => act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });

it('invalidates attendance-dependent draft reports, live contexts, site lists, tasks and costs after saving', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  const draftId = newId(), reviewedId = newId();
  const affected = [DPR_LISTS_KEY, DPR_SUMMARY_KEY, dprContextKey(PROJECT.id, day), dprKey(draftId), tasksKey(PROJECT.id), ['task-costs', PROJECT.id, day, day]];
  for (const key of affected) client.setQueryData(key, key[0] === 'doc' ? { projectId: PROJECT.id, reportDate: day, status: 'draft' } : []);
  client.setQueryData(dprKey(reviewedId), { projectId: PROJECT.id, reportDate: day, status: 'posted' });
  mount(client);
  await userEvent.click(await screen.findByRole('button', { name: worker.name + ' present' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
  await waitFor(() => expect(saved).toBe(true));
  await waitFor(() => expect(affected.every(key => client.getQueryState(key)?.isInvalidated || key[0] === 'tasks' && taskReads >= 2)).toBe(true));
  expect(client.getQueryState(dprKey(reviewedId))?.isInvalidated).toBe(false);
});

it('refreshes saved attendance on focus while preserving a local mark and its overtime', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: worker.name + ' present' }));
  await userEvent.click(screen.getByRole('button', { name: worker.name + ' more overtime' }));
  const before = reads;
  await focus();
  await waitFor(() => expect(reads).toBeGreaterThan(before));
  expect(screen.getByRole('button', { name: worker.name + ' present' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByLabelText(worker.name + ' overtime hours').textContent).toContain('0.5');
  expect(screen.getByRole('button', { name: 'Save attendance (1)' })).toHaveProperty('disabled', false);
  expect(saved).toBe(false);
});

it('hides attendance summary counts when a focus refresh fails and keeps the unsaved mark', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: worker.name + ' present' }));
  fail = true;
  await focus();
  await screen.findByText('Attendance read interrupted');
  expect(screen.queryByLabelText('Summary')).toBeNull();
  expect(screen.getByRole('button', { name: 'Save attendance (1)' })).toHaveProperty('disabled', true);
  fail = false;
  await userEvent.click(screen.getByRole('button', { name: 'Retry attendance' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save attendance (1)' })).toHaveProperty('disabled', false));
  expect(screen.getByRole('button', { name: worker.name + ' present' }).getAttribute('aria-pressed')).toBe('true');
});


it.each([403, 404])('purges a denied %s grid, keeps edits private across 503 and remount, and recovers only after a successful check', async deniedStatus => {
  let response = 0;
  const taskId = newId(), lockedId = newId();
  const gridKey = ['attendance', PROJECT.id, day];
  const draftKey = `aghora.attendance.v1.${staff.id}.${PROJECT.id}.${day}`;
  server.use(
    http.get('/api/projects/:id/tasks', () => HttpResponse.json([{ id: taskId, projectId: PROJECT.id, name: 'Private site task', code: null, active: true, createdAt: day, labourDays: '2.0', lastWorked: day }])),
    http.get('/api/projects/:id/attendance', () => {
      if (response) return HttpResponse.json({ code: 'DENIED', message: response === 503 ? 'Cannot check this day' : 'This day is unavailable' }, { status: response });
      return HttpResponse.json({ projectId: PROJECT.id, from: day, to: day, labourers: [
        { partyId: worker.id, name: worker.name, days: { [day]: { status: 'P', otHours: '1.5', taskId, outsideGeofence: true, locked: false } } },
        { partyId: lockedId, name: 'Private locked worker', days: { [day]: { status: 'P', otHours: '3.0', taskId, outsideGeofence: true, locked: true } } },
      ] });
    }),
  );
  const client = mount();
  const unrelated = ['attendance', newId(), '2026-11-01'];
  const other = { projectId: unrelated[1], labourers: [] };
  client.setQueryData(unrelated, other);
  await userEvent.click(await screen.findByRole('button', { name: worker.name + ' more overtime' }));
  expect(screen.getByLabelText(worker.name + ' overtime hours').textContent).toContain('2.0');
  expect(screen.getByText('Private locked worker')).toBeTruthy();
  const privateUi = () => {
    expect(screen.queryByText(worker.name)).toBeNull();
    expect(screen.queryByText('Private locked worker')).toBeNull();
    expect(screen.queryByText('Private site task')).toBeNull();
    expect(screen.queryByLabelText(worker.name + ' overtime hours')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save attendance/ })).toBeNull();
    expect(screen.queryByText('Group photo')).toBeNull();
  };
  response = deniedStatus;
  await focus();
  await screen.findByText('This day is unavailable');
  privateUi();
  await waitFor(() => expect(client.getQueryData(gridKey)).toBeUndefined());
  expect(client.getQueryData(tasksKey(PROJECT.id))).toBeUndefined();
  expect(client.getQueryData(unrelated)).toEqual(other);
  expect(localStorage.getItem(draftKey)).toContain('"ot":2');
  response = 503;
  await userEvent.click(screen.getByRole('button', { name: 'Retry attendance' }));
  await screen.findByText('Cannot check this day');
  privateUi();
  view.unmount();
  mount(client);
  await screen.findByText('Cannot check this day');
  privateUi();
  expect(localStorage.getItem(draftKey)).toContain('"ot":2');
  response = 0;
  await waitFor(() => expect(screen.getByRole('button', { name: 'Retry attendance' })).toHaveProperty('disabled', false));
  await userEvent.click(screen.getByRole('button', { name: 'Retry attendance' }));
  expect(await screen.findByRole('button', { name: worker.name + ' more overtime' })).toBeTruthy();
  expect(screen.getByLabelText(worker.name + ' overtime hours').textContent).toContain('2.0');
  expect(screen.getByRole('button', { name: 'Save attendance (1)' })).toHaveProperty('disabled', false);
  expect(saved).toBe(false);
});

describe('the draft survives the app closing (Pass 7, 4.6)', () => {
  const draftKey = () => `aghora.attendance.v1.${staff.id}.${PROJECT.id}.${day}`;
  const crew = [worker, { ...worker, id: newId(), name: 'Second fictional worker' }, { ...worker, id: newId(), name: 'Third fictional worker' }];

  it('marks survive closing the app', async () => {
    server.use(http.get('/api/parties', () => HttpResponse.json(crew)));
    mount();
    for (const w of crew) await userEvent.click(await screen.findByRole('button', { name: w.name + ' present' }));
    expect(screen.getByRole('button', { name: 'Save attendance (3)' })).toBeTruthy();
    view.unmount();
    sessionStorage.clear();
    mount();
    expect(await screen.findByText('Unsaved attendance restored')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save attendance (3)' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(draftKey())!)).toMatchObject({ savedAt: expect.any(Number), marks: expect.any(Object) });
  });

  it('draft older than 48 hours is dropped', async () => {
    const marks = { [worker.id]: { mark: { status: 'P', ot: 0, taskId: null }, expected: null } };
    localStorage.setItem(draftKey(), JSON.stringify({ savedAt: Date.now() - 49 * 3600_000, marks }));
    mount();
    expect(await screen.findByRole('button', { name: worker.name + ' present' })).toBeTruthy();
    expect(screen.queryByText('Unsaved attendance restored')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save attendance' })).toBeTruthy();
    expect(localStorage.getItem(draftKey())).toBeNull();
  });

  it('conflict message appears once', async () => {
    mount();
    await userEvent.click(await screen.findByRole('button', { name: worker.name + ' present' }));
    // Someone else marks the worker absent before this save arrives.
    server.use(
      http.put('/api/projects/:id/attendance/:date', () => HttpResponse.json({ code: 'ATTENDANCE_CHANGED', message: CONFLICT_MESSAGES.ATTENDANCE_CHANGED }, { status: 409 })),
      http.get('/api/projects/:id/attendance', () =>
        HttpResponse.json({ projectId: PROJECT.id, from: day, to: day, labourers: [{ partyId: worker.id, name: worker.name, days: { [day]: { status: 'A', otHours: '0.0', outsideGeofence: false, locked: false } } }] }),
      ),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save attendance (1)' }));
    expect(await screen.findByRole('region', { name: worker.name + ' attendance review' })).toBeTruthy();
    expect(screen.getAllByText(CONFLICT_MESSAGES.ATTENDANCE_CHANGED)).toHaveLength(1);
    expectEachMessageOnce(view.container);
  });

  it("signing out removes this user's drafts only", async () => {
    const mine = draftKey(), theirs = `aghora.attendance.v1.${newId()}.${PROJECT.id}.${day}`;
    localStorage.setItem(mine, '{}');
    localStorage.setItem(theirs, '{}');
    const payload = btoa(JSON.stringify({ sub: staff.id })).replace(/=+$/, '');
    setTokens({ accessToken: `x.${payload}.y`, refreshToken: 'r' });
    server.use(http.post('/api/auth/logout', () => HttpResponse.json({})));
    await logout();
    expect(localStorage.getItem(mine)).toBeNull();
    expect(localStorage.getItem(theirs)).toBe('{}');
  });
});
