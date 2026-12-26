import { CREDIT_NOTE_GST_NOTE, ERROR_MESSAGES } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import type { BookingCredit, BookingDetail } from './types';

// Pass 10, 2.2: the "Agreed credits" card on the booking page.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function credit(over: Partial<BookingCredit> = {}): BookingCredit {
  return {
    id: newId(), bookingId: 'b', creditNo: 1, description: 'Flush doors instead of teak (fictional)', amountPaise: 3_000_000, status: 'proposed', state: 'proposed',
    agreedDocumentId: null, agreedDocumentTitle: null, agreedBy: null, agreedAt: null, stageId: null, stageName: null, stageInvoiceStatus: null,
    creditNoteId: null, creditNoteNo: null, creditNoteStatus: null, creditNoteTotalPaise: null, withdrawnReason: null, createdAt: '2026-12-22T05:00:00.000Z', ...over,
  };
}

let b: BookingDetail;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  b = turnkeyBooking();
  b = { ...b, credits: [credit({ bookingId: b.id })], money: { ...b.money, creditsAgreedPaise: 0, creditsWaitingPaise: 0, creditedPaise: 0 } };
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.post('/api/booking-credits/:id/agree', () => HttpResponse.json({ code: 'CREDIT_NEEDS_SIGNED_CHANGE', message: ERROR_MESSAGES.CREDIT_NEEDS_SIGNED_CHANGE }, { status: 422 })),
  );
});

const card = async () => screen.findByRole('region', { name: 'Agreed credits' });

it('the credit goes to the client on WhatsApp, with the GST note', async () => {
  renderApp(`/bookings/${b.id}`);
  const c = await card();
  expect(within(c).getByText(/Credit note under section 34 of the CGST Act\. CA to confirm\./)).toBeTruthy();
  expect(CREDIT_NOTE_GST_NOTE).toBe('Credit note under section 34 of the CGST Act. CA to confirm.');
  const href = within(c).getByRole('link', { name: 'Send to client on WhatsApp' }).getAttribute('href')!;
  expect(href.startsWith('https://wa.me/919826012345?text=')).toBe(true);
  expect(decodeURIComponent(href)).toContain('You get a credit of ₹30,000 + GST (credit CR-1)');
});

it('agreeing without the signed change says so once', async () => {
  const { container } = renderApp(`/bookings/${b.id}`);
  await userEvent.click(within(await card()).getByRole('button', { name: 'Client agreed' }));
  const dialog = await screen.findByRole('dialog', { name: 'Did the client sign credit CR-1?' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Record agreement' }));
  expect(await within(dialog).findByText(ERROR_MESSAGES.CREDIT_NEEDS_SIGNED_CHANGE)).toBeTruthy();
  expectEachMessageOnce(container);
});

it('a credit given by a credit note links to it', async () => {
  b = { ...b, credits: [credit({ bookingId: b.id, status: 'agreed', state: 'credit_note', agreedAt: '2026-12-23T05:00:00.000Z', creditNoteId: newId(), creditNoteNo: 'CN/26-27/00001', creditNoteStatus: 'posted' })] };
  renderApp(`/bookings/${b.id}`);
  const c = await card();
  expect(within(c).getByRole('link', { name: 'CN/26-27/00001' })).toBeTruthy();
  expect(within(c).getByText('Given by a credit note')).toBeTruthy();
});

it('review M-5: a credit whose note was cancelled can have its note made again', async () => {
  const posts: string[] = [];
  b = { ...b, credits: [credit({ bookingId: b.id, status: 'agreed', state: 'waiting', noteAgain: true, agreedAt: '2026-12-23T05:00:00.000Z', creditNoteId: newId(), creditNoteNo: null, creditNoteStatus: 'cancelled' })] };
  server.use(
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.post('/api/booking-credits/:id/credit-note', ({ params }) => {
      posts.push(params.id as string);
      return HttpResponse.json({ code: 'CREDIT_NOTE_MORE_THAN_INVOICE', message: ERROR_MESSAGES.CREDIT_NOTE_MORE_THAN_INVOICE('₹10,000') }, { status: 422 });
    }),
  );
  const { container } = renderApp(`/bookings/${b.id}`);
  const c = await card();
  await userEvent.click(within(c).getByRole('button', { name: 'Make credit note again' }));
  expect(await within(c).findByText(ERROR_MESSAGES.CREDIT_NOTE_MORE_THAN_INVOICE('₹10,000'))).toBeTruthy();
  expect(posts).toEqual([b.credits![0]!.id]);
  expectEachMessageOnce(container);
});

it('Pass 13 T-2: a credit agreed after the final account was signed, its note discarded, can have its note made again or be withdrawn', async () => {
  const posts: string[] = [];
  b = {
    ...b,
    billing: { mode: 'stages', canChange: false, lockedBy: null, finalAccountSigned: true },
    credits: [
      credit({ bookingId: b.id, creditNo: 1, status: 'agreed', state: 'waiting', noteAgain: true, countedBySignedAccount: false, agreedAt: '2026-12-23T05:00:00.000Z', creditNoteId: newId(), creditNoteNo: null, creditNoteStatus: 'cancelled' }),
      credit({ bookingId: b.id, creditNo: 2, description: 'Grill left out (fictional)', status: 'agreed', state: 'waiting', noteAgain: false, countedBySignedAccount: true, agreedAt: '2026-12-20T05:00:00.000Z' }),
    ],
  } as BookingDetail;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.post('/api/booking-credits/:id/credit-note', ({ params }) => {
      posts.push(params.id as string);
      return HttpResponse.json(b.credits![0]);
    }),
  );
  const { container } = renderApp(`/bookings/${b.id}`);
  const c = await card();
  const [late, counted] = within(c).getAllByRole('listitem');
  expect(within(late!).getByText('Agreed, needs its credit note')).toBeTruthy();
  expect(within(late!).getByText('Agreed after the final account by trade was signed, so its own credit note gives it. That note was discarded: make it again, or withdraw the credit.')).toBeTruthy();
  expect(within(late!).getByRole('button', { name: 'Withdraw' })).toBeTruthy();
  await userEvent.click(within(late!).getByRole('button', { name: 'Make credit note again' }));
  await screen.findByText('Credit note drafted again for approval');
  expect(posts).toEqual([b.credits![0]!.id]);
  // The signed account took the other off its final bill: nothing to make again, nothing to withdraw.
  expect(within(counted!).getByText('Taken off by the final account')).toBeTruthy();
  expect(within(counted!).queryByRole('button', { name: 'Withdraw' })).toBeNull();
  expect(within(counted!).queryByRole('button', { name: 'Make credit note again' })).toBeNull();
  expectEachMessageOnce(container);
});
