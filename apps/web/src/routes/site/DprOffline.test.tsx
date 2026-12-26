import { ERROR_MESSAGES, type DprCreate } from '@aghora/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnceOnPage, testQueryClient } from '../../test-utils';
import { todayIst } from '../../workflow';
import { DprForm } from './DprForm';
import type { DprContext } from './types';

// Pass 11, 3.9: a supervisor saves the daily report on a phone with no signal. Fictional names.
const server = setupServer();
const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
const date = todayIst();
let online: boolean;
let creates: DprCreate[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  online = false;
  creates = [];
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  vi.stubGlobal('innerWidth', 390);
  const context: DprContext = { projectId: PROJECT.id, date, existing: null, direct: [], received: [], issued: [], openHindrances: [], woItems: [] };
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/projects/:id/dpr-context/:date', () => HttpResponse.json(context)),
    http.get('/api/contractors', () => HttpResponse.json([])),
    http.get('/api/norms', () => HttpResponse.json([])),
    http.post('/api/dpr', async ({ request }) => {
      // With no signal the request never leaves the phone.
      if (!online) return HttpResponse.error();
      creates.push((await request.json()) as DprCreate);
      return HttpResponse.json({ code: 'STOP', message: 'Stopped by the test after the save arrived.' }, { status: 422 });
    }),
  );
});

it('the daily report keeps the entry and shows the message once', async () => {
  render(
    <QueryClientProvider client={testQueryClient()}>
      <DprForm projectId={PROJECT.id} onSaved={vi.fn()} />
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Add work done' }));
  await userEvent.type(screen.getByLabelText('What was done'), 'Fictional plaster, first floor');
  await userEvent.type(screen.getByLabelText('Notes'), 'Keep this site note');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByText(ERROR_MESSAGES.NOT_SAVED_NO_CONNECTION);
  // Nothing reached the server, so there is no saved report to check.
  expect(screen.queryByText('Report save not confirmed')).toBeNull();
  expect(screen.getAllByText(ERROR_MESSAGES.NOT_SAVED_NO_CONNECTION)).toHaveLength(1);
  expectEachMessageOnceOnPage();
  // The entry is still on the screen.
  expect(screen.getByLabelText('What was done')).toHaveProperty('value', 'Fictional plaster, first floor');
  expect(screen.getByLabelText('Notes')).toHaveProperty('value', 'Keep this site note');
  expect(creates).toHaveLength(0);
  // Signal is back: Save again sends it.
  online = true;
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]!.work[0]).toMatchObject({ activity: 'Fictional plaster, first floor' });
});
