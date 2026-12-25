import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import type { FinalAccountData, FinalFigures } from './FinalAccount';
import type { BookingDetail } from './types';
import { worksFinalAccountData } from '../works/billFixtures';

// Pass 10, 2.3: the "Final account" card on the booking page, and its print.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const FIGURES: FinalFigures = {
  agreementNo: 'AGR-FIX-1',
  floors: [{ name: 'Ground floor', areaSqft: '900.000' }, { name: 'First floor', areaSqft: '920.000' }],
  totalAreaSqft: '1820.000',
  ratePaise: 200_000,
  agreedRatePaise: 170_000,
  rateNote: 'Rate as revised for the bigger first floor (fictional)',
  measuredValuePaise: 364_000_000,
  extrasPaise: 15_000_000,
  creditsPaise: 3_000_000,
  beforeGstPaise: 376_000_000,
  gstBps: 1800,
  gstPaise: 67_680_000,
  totalPaise: 443_680_000,
  demandedPaise: 0,
  receivedPaise: 400_000_000,
  tdsPaise: 4_000_000,
  balancePaise: 43_680_000,
  agreedValuePaise: 170_000_000,
  differencePaise: 194_000_000,
  gstNote: 'GST at 18%: CA to confirm',
};

let b: BookingDetail;
let fa: FinalAccountData;
let extraPosted: unknown = null;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  b = turnkeyBooking();
  extraPosted = null;
  fa = {
    booking: { id: b.id, bookingNo: b.bookingNo, stage: 'booked', clientName: 'Fictional Client', projectCode: 'SIGNED-1', projectName: 'Fictional house', siteAddress: null },
    saved: { status: 'draft', signedOn: null, signedDocumentId: null, measurementDocumentId: null, rateNote: FIGURES.rateNote, updatedAt: '2026-12-23T05:00:00.000Z' },
    current: FIGURES,
    snapshot: null,
    balanceDueBy: null,
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.get(`/api/bookings/${b.id}/final-account`, () => HttpResponse.json(fa)),
    http.post(`/api/bookings/${b.id}/extras`, async ({ request }) => {
      extraPosted = await request.json();
      return HttpResponse.json({ id: 'x' }, { status: 201 });
    }),
  );
});

const card = async () => screen.findByRole('region', { name: 'Final account' });

it('difference links to extra and credit', async () => {
  const { container } = renderApp(`/bookings/${b.id}`);
  const c = await card();
  expect(await within(c).findByText('Measured value differs from the agreed value by ₹19,40,000. Add it as a client extra, or as an agreed credit.')).toBeTruthy();
  expect(within(c).getByText('GST at 18%: CA to confirm')).toBeTruthy();
  expect(within(c).getByText(/of which TDS deducted by the client ₹40,000/)).toBeTruthy();
  expect(within(c).getByRole('button', { name: 'Add as agreed credit' })).toBeTruthy();
  // Pass 10, 2.7: the text for the client goes out through share.ts as a wa.me link.
  const share = within(c).getByRole('link', { name: 'Send on WhatsApp' });
  expect(share.getAttribute('href')).toBe(
    `https://wa.me/919826012345?text=${encodeURIComponent('Dear Mrs A. Sharma, the final account of BK/26-27/0004: measured area 1,820 sq ft, total ₹44,36,800 with GST, received ₹40,00,000. Balance ₹4,36,800. Please check it, sign it and send it back to us. – Aghora Buildcon')}`,
  );
  await userEvent.click(within(c).getByRole('button', { name: 'Add as client extra' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add an extra' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add extra' }));
  await screen.findByText('Extra added. Send it to the client for a yes.');
  expect(extraPosted).toEqual({ description: 'Final account: measured area 1,820 sq ft', amountPaise: 194_000_000 });
  expectEachMessageOnce(container);
});

it('signed shows the balance due date and fixed figures', async () => {
  fa = { ...fa, saved: { ...fa.saved!, status: 'signed', signedOn: '2026-12-23' }, snapshot: FIGURES, current: { ...FIGURES, receivedPaise: 410_000_000 }, balanceDueBy: '2026-12-30' };
  renderApp(`/bookings/${b.id}`);
  const c = await card();
  expect(await within(c).findByText(/Balance due by 30 Dec 2026/)).toBeTruthy();
  expect(within(c).getByText(/Received since signing: ₹1,00,000/)).toBeTruthy();
  expect(within(c).queryByRole('button', { name: 'Add as client extra' })).toBeNull();
});

it('print has two signature lines', async () => {
  renderApp(`/bookings/${b.id}/final-account/print`);
  const doc = await screen.findByRole('article', { name: 'Final account' });
  expect(within(doc).getAllByTestId('signature-line')).toHaveLength(2);
  expect(within(doc).getByText('Agreement AGR-FIX-1')).toBeTruthy();
  expect(within(doc).getByText('GST at 18%: CA to confirm')).toBeTruthy();
  expect(within(doc).getByRole('table', { name: 'Floor sheet' })).toBeTruthy();
});

it('review I-2: money received before the ERP is its own line, and counts', async () => {
  fa = { ...fa, current: { ...FIGURES, receivedPaise: 400_000_000, receivedBeforeErpPaise: 150_000_000, beforeErpOpeningNo: 'OB/26-27/00001' } };
  renderApp(`/bookings/${b.id}`);
  const c = await card();
  const before = await within(c).findByText('Received before the ERP (opening OB/26-27/00001)');
  expect(before.closest('div')!.textContent).toContain('₹15,00,000');
  expect(within(c).getByText('Received in the app').closest('div')!.textContent).toContain('₹25,00,000');
  expect(within(c).getByText('Balance').closest('div')!.textContent).toContain('₹4,36,800');
});

it('review I-1: a trade works booking shows its final account by trade, not the area one', async () => {
  b = { ...b, quotation: { ...b.quotation!, kind: 'works' } };
  let asked = false;
  server.use(
    http.get(`/api/bookings/${b.id}/final-account`, () => { asked = true; return HttpResponse.json(fa); }),
    http.get(`/api/bookings/${b.id}/works-final-account`, () => HttpResponse.json(worksFinalAccountData({}, b.id))),
  );
  const { container } = renderApp(`/bookings/${b.id}`);
  const c = await screen.findByRole('region', { name: 'Final account by trade' });
  expect(await within(c).findByRole('list', { name: 'Painting' })).toBeTruthy();
  expect(within(c).queryByRole('button', { name: 'Measure' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Final account' })).toBeNull();
  expect(asked).toBe(false);
  expectEachMessageOnce(container);
});
