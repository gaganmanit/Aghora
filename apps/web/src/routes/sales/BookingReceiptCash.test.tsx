import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import type { BookingDetail, BookingReceipt } from './types';

/** Pass 9, 2.8: a booking receipt in cash over the limit says so before it is submitted (Group 1's 1.2). */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let b: BookingDetail;
let voucherCalls: string[];
const receipt = (over: Partial<BookingReceipt>): BookingReceipt => ({
  id: newId(), kind: 'payment', amountPaise: 25_000_000, voucherId: newId(), voucherNo: null, voucherStatus: 'draft', voucherType: 'receipt',
  date: '2026-12-21', narration: 'Cash at the office', createdAt: '2026-12-21T05:00:00Z', tdsPaise: 0, tdsSection: null, ...over,
});

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  voucherCalls = [];
  const draft = receipt({});
  const posted = receipt({ voucherNo: 'RV/26-27/0004', voucherStatus: 'posted', amountPaise: 5_000_000, tdsPaise: 50_000, tdsSection: '194C' });
  b = turnkeyBooking({ receipts: [draft, posted] });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/accounts', () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.get(`/api/bookings/${b.id}/choices`, () => HttpResponse.json([])),
    http.get('/api/vouchers/:id', ({ params }) => {
      voucherCalls.push(String(params.id));
      return HttpResponse.json({
        id: params.id, type: 'receipt', status: 'draft', date: '2026-12-21',
        cashWarnings: [{ kind: 'receipt', partyId: b.client.id, partyName: 'Mrs A. Sharma', date: '2026-12-21', totalPaise: 25_000_000, limitPaise: 20_000_000 }],
      });
    }),
  );
});

it('a draft cash receipt of ₹2 lakh or more warns before it is submitted', async () => {
  const { container } = renderApp(`/bookings/${b.id}`);
  const warning = await screen.findByRole('status', { name: 'Cash limit' });
  expect(warning.textContent).toContain('Cash received from Mrs A. Sharma on 21 Dec 2026: ₹2,50,000, at or above ₹2,00,000. Only the owner can approve it, with a reason');
  // Only the receipt still waiting is read; the posted one is not.
  await waitFor(() => expect(voucherCalls).toEqual([b.receipts[0]!.voucherId]));
  expectEachMessageOnce(container);
});

it('the receipt line names the TDS section with the section 393 note', async () => {
  renderApp(`/bookings/${b.id}`);
  const list = await screen.findByRole('region', { name: 'Receipts' });
  expect(await within(list).findByText(/TDS ₹500.00 under 194C \(CA to confirm: Income-tax Act 2025 section 393 mapping\)/)).toBeTruthy();
});
