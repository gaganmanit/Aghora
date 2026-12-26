import { ERROR_MESSAGES, TDS_2025_NOTE } from '@aghora/shared';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { ClientReceipt } from './ReceiptPrintPage';

// Pass 8, 2.3: the client's receipt, printed on A4 and sent on WhatsApp.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const bookingId = newId();
const receiptId = newId();
const receipt: ClientReceipt = {
  rvNo: 'RV/26-27/00042', date: '2026-12-22',
  client: { name: 'Fictional Verma', address: '12 Arera Colony, Bhopal', phone: '9876543210' },
  bookingNo: 'BK/26-27/007', projectName: 'Verma House', unitOrSite: 'Arera Colony, Bhopal',
  amountPaise: 50_000_000, amountInWords: 'Five lakh rupees only', instrumentRef: 'SBIN526351234567', cashOrBank: 'bank',
  tdsPaise: 500_000, tdsSection: '194-IA', stageName: 'Plinth',
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
  );
});

it('shows UTR and words', async () => {
  server.use(http.get(`/api/bookings/${bookingId}/receipts/${receiptId}`, () => HttpResponse.json(receipt)));
  renderApp(`/bookings/${bookingId}/receipts/${receiptId}/print`);
  expect(await screen.findByText('Five lakh rupees only')).toBeTruthy();
  expect(screen.getByText('SBIN526351234567')).toBeTruthy();
  expect(screen.getByText('RV/26-27/00042')).toBeTruthy();
  expect(screen.getByText('Plinth')).toBeTruthy();
  expect(screen.getByText('TDS deducted by you: ₹5,000 under 194-IA (CA to confirm: Income-tax Act 2025 section 393 mapping)')).toBeTruthy();
  expect(screen.getByText(TDS_2025_NOTE)).toBeTruthy();
  const href = screen.getByRole('link', { name: 'Send on WhatsApp' }).getAttribute('href')!;
  expect(href).toBe(
    'https://wa.me/919876543210?text=' +
      encodeURIComponent('Received with thanks ₹5,00,000 by UTR SBIN526351234567 on 22 Dec 2026 towards BK/26-27/007. Receipt RV/26-27/00042.'),
  );
  expect(decodeURIComponent(href)).not.toMatch(/costRate|margin|Margin/);
});

it('a receipt not yet approved says so once', async () => {
  server.use(
    http.get(`/api/bookings/${bookingId}/receipts/${receiptId}`, () =>
      HttpResponse.json({ code: 'RECEIPT_NOT_POSTED', message: ERROR_MESSAGES.RECEIPT_NOT_POSTED }, { status: 409 }),
    ),
  );
  renderApp(`/bookings/${bookingId}/receipts/${receiptId}/print`);
  expect(await screen.findByText(ERROR_MESSAGES.RECEIPT_NOT_POSTED)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Send on WhatsApp' })).toBeNull();
  expectEachMessageOnce(document.body);
});
