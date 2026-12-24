import { ERROR_MESSAGES, WIP_NOTE } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { WipData } from './WipWorksheet';

// Pass 10, 2.5: the 31 March work-in-progress worksheet of a turnkey booking.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const ID = '00000000-0000-4000-8000-000000000051';
const base: WipData = {
  fy: '26-27',
  asOn: '2027-03-31',
  reversalOn: '2027-04-01',
  note: WIP_NOTE,
  booking: { id: ID, bookingNo: 'BK/26-27/0004', clientName: 'Mrs A. Sharma (fictional)', projectId: 'p', projectCode: 'VILLA-1', projectName: 'Fictional villa' },
  agreedValuePaise: 400_000_000,
  extrasPaise: 0,
  creditsPaise: 0,
  contractValuePaise: 400_000_000,
  costToDatePaise: 180_000_000,
  toFinishPaise: null,
  percentBps: null,
  earnedPaise: null,
  billedPaise: 200_000_000,
  differencePaise: null,
  journal: null,
};
const figured = (toFinishPaise: number): WipData => ({ ...base, toFinishPaise, percentBps: 5625, earnedPaise: 225_000_000, differencePaise: 25_000_000 });
let posted: unknown = null;
let refuse = false;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = null;
  refuse = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get(`/api/wip/:fy/${ID}`, ({ request }) => {
      const t = new URL(request.url).searchParams.get('toFinishPaise');
      return HttpResponse.json(t ? figured(Number(t)) : base);
    }),
    http.post(`/api/wip/:fy/${ID}/journal`, async ({ request }) => {
      posted = await request.json();
      if (refuse) return HttpResponse.json({ code: 'WIP_JOURNAL_EXISTS', message: ERROR_MESSAGES.WIP_JOURNAL_EXISTS }, { status: 409 });
      return HttpResponse.json(figured(140_000_000), { status: 201 });
    }),
  );
});

it('no estimate, no figure; typed, the difference shows', async () => {
  renderApp(`/bookings/${ID}/wip`);
  expect(await screen.findByText(WIP_NOTE)).toBeTruthy();
  const sheet = await screen.findByRole('region', { name: 'Worksheet' });
  expect(within(sheet).getByText('Type the cost to finish to see a figure.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Draft the journal and its reversal' })).toHaveProperty('disabled', true);
  await userEvent.type(within(sheet).getByLabelText('Cost to finish (your estimate)'), '1400000');
  await userEvent.tab();
  expect(await within(sheet).findByText('56.25%')).toBeTruthy();
  expect(within(sheet).getByText('Earned ahead of billing by ₹2,50,000.00')).toBeTruthy();
  expect(screen.getByText('Dr Unbilled work (1196), Cr Contract revenue (4100): ₹2,50,000.00.')).toBeTruthy();
});

it('a second pair is refused, its message shown once', async () => {
  refuse = true;
  const { container } = renderApp(`/bookings/${ID}/wip`);
  const sheet = await screen.findByRole('region', { name: 'Worksheet' });
  await userEvent.type(within(sheet).getByLabelText('Cost to finish (your estimate)'), '1400000');
  await userEvent.tab();
  await within(sheet).findByText('56.25%');
  await userEvent.click(screen.getByRole('button', { name: 'Draft the journal and its reversal' }));
  expect(await screen.findByText(ERROR_MESSAGES.WIP_JOURNAL_EXISTS)).toBeTruthy();
  expect(posted).toEqual({ toFinishPaise: 140_000_000 });
  expectEachMessageOnce(container);
});
