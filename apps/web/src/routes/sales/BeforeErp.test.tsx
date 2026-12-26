import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import type { BookingDetail } from './types';

/** Pass 11, 2.3: a stage demanded and paid before the ERP, on the booking page. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function withBeforeErp(posted: boolean): BookingDetail {
  const b = turnkeyBooking();
  b.stages[0] = { ...b.stages[0]!, state: 'before_erp', beforeErp: { docNo: 'R-17', date: '2026-11-15', demandedPaise: 10_000_000, receivedPaise: 10_000_000, openingNo: posted ? 'OB/26-27/00001' : null, posted } };
  b.beforeErp = [{ kind: 'advance', docNo: 'T-3', date: '2026-11-01', receivedPaise: 5_000_000, openingNo: posted ? 'OB/26-27/00001' : null, posted }];
  return b;
}

function serve(b: BookingDetail) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('money taken before the ERP on the booking', () => {
  it('the stage reads Received before the ERP', async () => {
    const b = withBeforeErp(true);
    serve(b);
    const { container } = renderApp(`/bookings/${b.id}`);
    const stage = (await screen.findByText('Received before the ERP: R-17, 15 Nov 2026')).closest('li') as HTMLElement;
    expect(within(stage).getByText('Plinth')).toBeTruthy();
    // It is not demanded again.
    expect(within(stage).queryByRole('button', { name: 'Raise demand' })).toBeNull();
    expect(within(stage).queryByText('Not demanded')).toBeNull();
    expect(screen.getByText('Received before the ERP: T-3, 1 Nov 2026')).toBeTruthy();
    expect(screen.queryByText("Waiting for the opening's approval")).toBeNull();
    expectEachMessageOnce(container);
  });

  it('an opening not yet approved counts nothing, and says so', async () => {
    const b = withBeforeErp(false);
    serve(b);
    renderApp(`/bookings/${b.id}`);
    await screen.findByText('Received before the ERP: R-17, 15 Nov 2026');
    expect(screen.getAllByText("Waiting for the opening's approval")).toHaveLength(2);
  });
});
