import { ERROR_MESSAGES, type DprCreate } from '@aghora/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnceOnPage, testQueryClient, useFakeOutbox } from '../../test-utils';
import { entriesOf, sendOutbox } from '../../offline/outbox';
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
beforeEach(async () => {
  await useFakeOutbox();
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
      return HttpResponse.json({ id: 'dpr-1', status: 'draft' }, { status: 201 });
    }),
  );
});

// Pass 13, 1.1 (research R1): with no signal the report is no longer only kept on the screen. It goes to
// the phone's outbox with its request id, the form clears, and the outbox sends it once there is signal.
it('offline save says Saved on this phone', async () => {
  render(
    <QueryClientProvider client={testQueryClient()}>
      <DprForm projectId={PROJECT.id} onSaved={vi.fn()} />
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Add work done' }));
  await userEvent.type(screen.getByLabelText('What was done'), 'Fictional plaster, first floor');
  await userEvent.type(screen.getByLabelText('Notes'), 'Keep this site note');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByText(ERROR_MESSAGES.OUTBOX_SAVED);
  expect(screen.queryByText(ERROR_MESSAGES.NOT_SAVED_NO_CONNECTION)).toBeNull();
  expect(screen.queryByText('Report save not confirmed')).toBeNull();
  expectEachMessageOnceOnPage();
  // The form is cleared for the next entry; the report waits on the phone.
  expect(screen.queryByLabelText('What was done')).toBeNull();
  expect(screen.getByLabelText('Notes')).toHaveProperty('value', '');
  expect(creates).toHaveLength(0);
  const [kept] = await entriesOf(supervisor.id);
  expect(kept).toMatchObject({ kind: 'dpr', createPath: '/api/dpr', submitPath: null, label: expect.stringContaining('Daily report, ') });
  expect(kept!.body).toMatchObject({ projectId: PROJECT.id, reportDate: date, notes: 'Keep this site note', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  // Signal is back: the outbox sends it, with the same request id.
  online = true;
  await sendOutbox(supervisor.id);
  expect(creates).toHaveLength(1);
  expect(creates[0]!.work[0]).toMatchObject({ activity: 'Fictional plaster, first floor' });
  expect((creates[0] as DprCreate & { requestId: string }).requestId).toBe(kept!.body.requestId);
});
