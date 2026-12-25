import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import type { BookingRow } from './types';

/** Pass 11 review M-12: the bookings list names a trade works booking as the booking page does. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const row = (p: Partial<BookingRow>): BookingRow => ({
  id: newId(), bookingNo: 'BK/26-27/00004', kind: 'turnkey', stage: 'booked', projectId: PROJECT.id, projectCode: 'WORKS-1', projectName: 'Fictional repaint',
  unitId: null, unitNo: null, unitType: null, tier: null, clientPartyId: newId(), clientName: 'Mrs N. Saxena (fictional)', clientPhone: null,
  channelPartnerName: null, bookingDate: '2026-12-20', holdUntil: null, agreementDate: '2026-12-20', agreementValuePaise: 25_000_000, gstBps: 1800,
  registeredOn: null, demandedPaise: 0, receivedPaise: 0, createdAt: '2026-12-20T05:00:00.000Z', ...p,
});

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/bookings', () =>
      HttpResponse.json([
        row({ quotationKind: 'works' }),
        row({ id: newId(), bookingNo: 'BK/26-27/00005', tier: 'premium', quotationKind: 'turnkey', clientName: 'Mr T. House (fictional)' }),
      ]),
    ),
  );
});

it('a works booking reads Trade works, a house reads Turnkey house', async () => {
  renderApp('/bookings');
  // Pass 12, 4.8: the Kind filter offers "Trade works" too; the row's own label is the one in the table.
  await screen.findByText('Turnkey house, Premium');
  const works = screen.getAllByText('Trade works').find((el) => el.closest('tr, li'))!;
  expect(works.closest('tr, li')!.textContent).toContain('Mrs N. Saxena (fictional)');
  expect(works.closest('tr, li')!.textContent).not.toContain('Turnkey house');
  expect(screen.getByText('Turnkey house, Premium')).toBeTruthy();
});
