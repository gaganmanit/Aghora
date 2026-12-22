import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import type { Project } from '../masters/types';
import type { ProjectTask } from './types';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());
const server = setupServer(),
  a = { ...PROJECT, id: newId(), code: 'FIC-A', name: 'Fictional original site' },
  b = { ...PROJECT, id: newId(), code: 'FIC-B', name: 'Fictional other site' };
const staff = { ...user('supervisor'), projectIds: [a.id, b.id] },
  task: ProjectTask = {
    id: newId(),
    projectId: a.id,
    name: 'Original fictional task',
    code: 'TASK-A',
    active: true,
    createdAt: '2026-12-13T01:00:00.000Z',
    labourDays: '0.0',
    lastWorked: null,
  };
let projects: Project[], writes: Array<{ method: string; url: string; body: unknown }>, failRead: boolean, currentUser: typeof staff;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  localStorage.setItem('aghora.attendance.project', a.id);
  projects = [a, b];
  writes = [];
  failRead = false;
  currentUser = staff;
  server.use(
    http.get('/api/me', () => HttpResponse.json(currentUser)),
    http.get('/api/projects', () => (failRead ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(projects))),
    http.get('/api/projects/:id/tasks', ({ params }) => HttpResponse.json(params.id === a.id ? [task] : [])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.post('/api/projects/:id/tasks', async ({ request, params }) => {
      const body = await request.json();
      writes.push({ method: 'POST', url: new URL(request.url).pathname, body });
      return HttpResponse.json({ ...task, ...(body as object), id: newId(), projectId: params.id }, { status: 201 });
    }),
    http.patch('/api/projects/:id/tasks/:taskId', async ({ request }) => {
      const body = await request.json();
      writes.push({ method: 'PATCH', url: new URL(request.url).pathname, body });
      return HttpResponse.json({ ...task, ...(body as object) });
    }),
  );
});
function open() {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/labour/tasks'] }));
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return qc;
}
async function edit(existing = false) {
  await userEvent.click(await screen.findByRole('button', { name: existing ? 'Edit Original fictional task' : 'New task' }));
  const d = within(await screen.findByRole('dialog'));
  await userEvent.clear(d.getByLabelText('Name'));
  await userEvent.type(d.getByLabelText('Name'), 'Keep this local task');
  await userEvent.clear(d.getByLabelText('Code (optional)'));
  await userEvent.type(d.getByLabelText('Code (optional)'), 'KEEP-1');
  return d;
}
it.each([false, true])('pins the original site and retains the %s draft when assignment falls back to another site', async (existing) => {
  const qc = open(),
    d = await edit(existing);
  projects = [b];
  await act(async () => qc.setQueryData(['projects'], projects));
  await d.findByText('Original site needs review');
  expect(d.getByLabelText('Name')).toHaveProperty('value', 'Keep this local task');
  expect(d.getByLabelText('Code (optional)')).toHaveProperty('value', 'KEEP-1');
  expect(d.getByRole('button', { name: existing ? 'Save' : 'Add task' })).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(0);
  const region = d.getByRole('region', { name: 'Task site review' });
  await waitFor(() => expect(document.activeElement).toBe(region));
  await userEvent.click(d.getByRole('button', { name: 'Check original site' }));
  await d.findByText('Original site is unavailable');
  expect(d.queryByRole('button', { name: 'Continue on original site' })).toBeNull();
  expect(writes).toHaveLength(0);
  projects = [b, a];
  await userEvent.click(d.getByRole('button', { name: 'Check original site' }));
  await userEvent.click(await d.findByRole('button', { name: 'Continue on original site' }));
  expect(writes).toHaveLength(0);
  expect(d.getByLabelText('Name')).toHaveProperty('value', 'Keep this local task');
  await userEvent.click(d.getByRole('button', { name: existing ? 'Save' : 'Add task' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    url: `/api/projects/${a.id}/tasks${existing ? '/' + task.id : ''}`,
    body: { name: 'Keep this local task', code: 'KEEP-1', active: true },
  });
});
it('keeps the drawer and its values readable when no project remains assigned', async () => {
  const qc = open(),
    d = await edit();
  projects = [];
  await act(async () => qc.setQueryData(['projects'], projects));
  await d.findByText('Original site needs review');
  expect(d.getByLabelText('Name')).toHaveProperty('value', 'Keep this local task');
  expect(d.getByRole('button', { name: 'Add task' })).toHaveProperty('disabled', true);
  expect(d.getAllByText(/Fictional original site/).length).toBeGreaterThan(0);
  expect(writes).toHaveLength(0);
});
it('preserves edits across a failed project refresh and permits an explicit same-site recovery only', async () => {
  const qc = open(),
    d = await edit(true);
  failRead = true;
  await act(async () => {
    await qc.refetchQueries({ queryKey: ['projects'] });
  });
  await d.findByText('Original site needs review');
  await userEvent.click(d.getByRole('button', { name: 'Check original site' }));
  await d.findByText('Could not check original site');
  expect(d.getByLabelText('Name')).toHaveProperty('value', 'Keep this local task');
  expect(writes).toHaveLength(0);
  failRead = false;
  await userEvent.click(d.getByRole('button', { name: 'Check original site' }));
  await userEvent.click(await d.findByRole('button', { name: 'Continue on original site' }));
  expect(writes).toHaveLength(0);
  await userEvent.click(d.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.url).toContain(a.id);
});
it('keeps the opening operator pinned when another account replaces the session', async () => {
  const qc = open(),
    d = await edit();
  currentUser = { ...staff, id: newId() };
  await act(async () => qc.setQueryData(['me'], currentUser));
  await d.findByText('Original site needs review');
  await userEvent.click(d.getByRole('button', { name: 'Check original site' }));
  await d.findByText('Original site is unavailable');
  expect(d.queryByRole('button', { name: 'Continue on original site' })).toBeNull();
  expect(writes).toHaveLength(0);
});
it('saves ordinary task edits once with fields held during a delayed request', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  server.use(
    http.patch('/api/projects/:id/tasks/:taskId', async ({ request }) => {
      writes.push({ method: 'PATCH', url: new URL(request.url).pathname, body: await request.json() });
      await gate;
      return HttpResponse.json(task);
    }),
  );
  open();
  const d = await edit(true);
  const form = d.getByLabelText('Name').closest('form')!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(d.getByLabelText('Name').closest('fieldset')).toHaveProperty('disabled', true);
  release();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(writes).toHaveLength(1);
});
