import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

/** Pass 13, 1.5: curing days after a pour, a missed day in red, ticks and props out, at 390 px. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = todayIst();
const castOn = plusDays(today, -3);
const pourId = newId();
let ticks: string[];
let propsBodies: Array<Record<string, unknown>>;
let view: { daysSet: boolean; ask: string | null };

const pour = () => ({
  id: pourId, projectId: PROJECT.id, projectCode: PROJECT.code, castOn, element: 'Column C7', grade: 'M20', cementKind: 'opc',
  curingUntil: plusDays(castOn, 7), propsOutAfter: plusDays(castOn, 14), propsOutOn: null, propsOutEngineer: null,
  ticked: [plusDays(castOn, 1), ...ticks], missed: [plusDays(castOn, 2)].filter((d) => !ticks.includes(d)), curingDone: false,
});

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  ticks = [];
  propsBodies = [];
  view = { daysSet: true, ask: null };
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/pours/curing', () => HttpResponse.json({ ...view, pours: view.daysSet ? [pour()] : [] })),
    http.post(`/api/pours/${pourId}/curing`, async ({ request }) => {
      const { date } = (await request.json()) as { date: string };
      ticks.push(date);
      return HttpResponse.json({ created: true, sampleId: pourId, date }, { status: 201 });
    }),
    http.post(`/api/pours/${pourId}/props-out`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      propsBodies.push(body);
      if (!body.engineerName) return HttpResponse.json({ code: 'PROPS_OUT_ENGINEER', message: ERROR_MESSAGES.PROPS_OUT_ENGINEER('the props-out date') }, { status: 422 });
      return HttpResponse.json({ id: pourId, propsOutOn: body.date, propsOutEngineer: body.engineerName, early: true });
    }),
  );
});

it('shows the missed day in red, ticks it, and props out early asks for the engineer', async () => {
  const { container } = renderApp(`/quality/curing?projectId=${PROJECT.id}`);
  const days = await screen.findByRole('list', { name: 'Curing days: Column C7' });
  expect(screen.getByText('1 day missed')).toBeTruthy();
  const missed = within(days).getByRole('button', { name: /missed$/ });
  await userEvent.click(missed);
  await waitFor(() => expect(ticks).toEqual([plusDays(castOn, 2)]));
  await waitFor(() => expect(screen.queryByText('1 day missed')).toBeNull());
  expectEachMessageOnce(container);

  await userEvent.click(screen.getByRole('button', { name: 'Props out' }));
  const dialog = await screen.findByRole('dialog', { name: 'Props out' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Record props out' }));
  expect(await within(dialog).findByText(ERROR_MESSAGES.PROPS_OUT_ENGINEER('the props-out date'))).toBeTruthy();
  expectEachMessageOnce(container);
  await userEvent.type(within(dialog).getByLabelText(/^Engineer's name/), 'Er. Fictional Rao');
  await userEvent.type(within(dialog).getByLabelText(/^Reason/), 'Back props kept');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Record props out' }));
  await waitFor(() => expect(propsBodies.at(-1)).toMatchObject({ date: today, engineerName: 'Er. Fictional Rao', reason: 'Back props kept' }));
});

it('with no days in Settings, says to ask the engineer', async () => {
  view = { daysSet: false, ask: ERROR_MESSAGES.CURING_NOT_SET };
  const { container } = renderApp(`/quality/curing?projectId=${PROJECT.id}`);
  expect(await screen.findByText(ERROR_MESSAGES.CURING_NOT_SET)).toBeTruthy();
  expectEachMessageOnce(container);
});
