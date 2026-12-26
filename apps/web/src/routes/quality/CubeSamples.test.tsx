import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { CubeSample } from './CubeSamples';

// Pass 8, 4.3 (research QA1): the cube register on a supervisor's phone.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let rows: CubeSample[];
let posted: unknown;
let patched: unknown;
const sample = (over: Partial<CubeSample>): CubeSample => ({
  id: newId(), projectId: PROJECT.id, projectCode: PROJECT.code, inspectionId: null, castOn: '2026-11-20', element: 'Column C4', grade: 'M20', fckMpa: 20, volumeCum: '3.50', samples: 1, samplesExpected: 1,
  result7Mpa: null, result28Mpa: null, tested28On: null, due7: '2026-11-27', due28: '2026-12-18', status: 'awaiting_7', actionNote: null, actionByName: null, actionAt: null, ...over,
});

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = patched = undefined;
  rows = [sample({ element: 'Column C4', result28Mpa: '18.5', tested28On: '2026-12-18', status: 'below_grade' }), sample({ element: 'Plinth beam', castOn: '2026-12-15', due7: '2026-12-22', due28: '2027-01-12' })];
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/cube-samples', () => HttpResponse.json(rows)),
    http.post('/api/cube-samples', async ({ request }) => {
      posted = await request.json();
      return HttpResponse.json(sample({ element: 'First floor slab' }), { status: 201 });
    }),
    http.patch('/api/cube-samples/:id', async ({ request }) => {
      patched = await request.json();
      return HttpResponse.json(rows[1]);
    }),
  );
});

it('lists results with the grade check and the IS 456 sample count', async () => {
  const { container } = renderApp(`/quality/cubes?projectId=${PROJECT.id}`);
  const table = await screen.findByRole('table', { name: 'Cube samples' });
  expect(within(table).getByText('Below grade')).toBeTruthy();
  expect(screen.getByText(/Table 11 check: engineer to confirm/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Add sample' }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.type(within(dialog).getByLabelText(/Element/), 'First floor slab');
  await userEvent.type(within(dialog).getByLabelText(/Volume/), '12');
  expect(within(dialog).getByText('IS 456 expects 2 samples for 12 m³')).toBeTruthy();
  await userEvent.type(within(dialog).getByLabelText(/Samples taken/), '2');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add sample' }));
  await waitFor(() => expect(posted).toMatchObject({ projectId: PROJECT.id, element: 'First floor slab', grade: 'M20', volumeCum: '12', samples: 2 }));
  expectEachMessageOnce(container);
});

it('the supervisor enters a 28-day result; the engineer\'s action is not theirs', async () => {
  renderApp(`/quality/cubes?projectId=${PROJECT.id}`);
  const table = await screen.findByRole('table', { name: 'Cube samples' });
  await userEvent.click(within(table).getByRole('button', { name: 'Enter results for Column C4' }));
  expect(await screen.findByText(/An owner or a manager records the engineer's action/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await userEvent.click(within(table).getByRole('button', { name: 'Enter results for Plinth beam' }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.type(within(dialog).getByLabelText(/7-day result/), '15.5');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patched).toEqual({ result7Mpa: '15.5', result28Mpa: null }));
});

it('an action recorded by someone else meanwhile is explained once, and the register is read again', async () => {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.patch('/api/cube-samples/:id', () =>
      HttpResponse.json({ code: 'CUBE_ACTION_RECORDED', message: "The engineer's action is already recorded, so the results stay as they are." }, { status: 409 }),
    ),
  );
  let reads = 0;
  server.use(http.get('/api/cube-samples', () => (++reads, HttpResponse.json(rows))));
  renderApp(`/quality/cubes?projectId=${PROJECT.id}`);
  const table = await screen.findByRole('table', { name: 'Cube samples' });
  await userEvent.click(within(table).getByRole('button', { name: /Record action for Column C4|Enter results for Column C4/ }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.type(within(dialog).getByLabelText(/Engineer's action/), 'Core test ordered');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(await within(dialog).findByText(/Someone recorded the engineer's action while you were writing/)).toBeTruthy();
  expect(within(dialog).queryByText("The engineer's action is already recorded, so the results stay as they are.")).toBeNull();
  await waitFor(() => expect(reads).toBeGreaterThan(1));
  expectEachMessageOnce(document.body);
});
