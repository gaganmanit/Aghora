import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import type { BookingDetail } from './types';

// Pass 10, 2.1: the booking's promised and actual dates.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let b: BookingDetail;
let puts: Array<Record<string, unknown>>;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  puts = [];
  b = turnkeyBooking({
    dates: {
      agreementNo: 'AGR-07', agreementRevision: 1, agreementStartOn: '2027-01-15', agreementCompletionOn: '2027-06-30',
      revisedCompletionOn: null, revisedNote: null, watchedCompletionOn: '2027-06-30', actualStartOn: null, actualCompletionOn: null,
    },
  });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.put(`/api/bookings/${b.id}/dates`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      puts.push(body);
      if (body.revisedCompletionOn && String(body.revisedNote ?? '').length < 5) {
        return HttpResponse.json({ code: 'REVISED_DATE_NEEDS_NOTE', message: ERROR_MESSAGES.REVISED_DATE_NEEDS_NOTE }, { status: 422 });
      }
      b = { ...b, dates: { ...b.dates!, revisedCompletionOn: body.revisedCompletionOn as string, revisedNote: body.revisedNote as string, watchedCompletionOn: body.revisedCompletionOn as string } };
      return HttpResponse.json(b.dates);
    }),
  );
});

it('shows the promised dates from the agreement', async () => {
  renderApp(`/bookings/${b.id}`);
  const card = await screen.findByRole('region', { name: 'Dates' });
  expect(within(card).getByText('Promised start / completion (from agreement AGR-07)')).toBeTruthy();
  expect(within(card).getByText(/15 Jan 2027/)).toBeTruthy();
  expect(within(card).getAllByText(/30 Jun 2027/).length).toBeGreaterThan(0);
  expect(within(card).getByText('Actual completion')).toBeTruthy();
});

it('a revised date needs its reason, said once', async () => {
  const { container } = renderApp(`/bookings/${b.id}`);
  const card = await screen.findByRole('region', { name: 'Dates' });
  await userEvent.click(within(card).getByRole('button', { name: 'Record dates' }));
  const dialog = await screen.findByRole('dialog', { name: "Record the house's dates" });
  await userEvent.type(within(dialog).getByLabelText('Revised completion'), '2027-07-31');
  await userEvent.type(within(dialog).getByLabelText('Why does it move?'), 'late');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save dates' }));
  expect(await within(dialog).findByText(ERROR_MESSAGES.REVISED_DATE_NEEDS_NOTE)).toBeTruthy();
  expectEachMessageOnce(container);
  await userEvent.type(within(dialog).getByLabelText('Why does it move?'), ': client added a terrace room');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save dates' }));
  await waitFor(() => expect(puts).toHaveLength(2));
  expect(puts[1]).toMatchObject({ revisedCompletionOn: '2027-07-31', revisedNote: 'late: client added a terrace room' });
  expect(await within(card).findByText('late: client added a terrace room')).toBeTruthy();
});
