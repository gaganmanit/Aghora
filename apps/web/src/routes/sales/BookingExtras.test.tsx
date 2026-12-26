import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import type { BookingDetail, BookingExtra } from './types';

// Pass 8, 2.1: the "Client extras" card on the booking page.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function extra(over: Partial<BookingExtra> = {}): BookingExtra {
  return {
    id: newId(), bookingId: 'b', extraNo: 1, description: 'Puja room in teak', amountPaise: 8_500_000, status: 'proposed',
    agreedNote: null, agreedBy: null, agreedAt: null, agreedDocumentId: null, agreedDocumentTitle: null, withdrawnReason: null,
    demandedAt: null, invoiceId: null, invoiceNo: null, invoiceStatus: null, invoiceTotalPaise: null,
    createdAt: '2026-12-20T05:00:00.000Z', updatedAt: '2026-12-20T05:00:00.000Z', ...over,
  };
}

function booking(extras: BookingExtra[], phone: string | null = '98765 43210'): BookingDetail {
  const id = newId();
  return {
    id, bookingNo: 'BK/26-27/007', kind: 'turnkey', projectId: PROJECT.id,
    unitId: null, clientPartyId: newId(), leadId: null, quotationId: null, tier: 'smart',
    channelPartnerId: null, stage: 'booked', bookingDate: todayIst(), holdUntil: null,
    agreementDate: todayIst(), agreementValuePaise: 300_000_000, gstBps: 1800,
    tokenAmountPaise: null, registeredOn: null, notes: null, cancelledAt: null,
    cancelReason: null, createdAt: '2026-12-12T05:00:00.000Z',
    client: { id: newId(), name: 'Fictional Verma', phone, address: null, gstin: null, pan: null, stateCode: '23' },
    project: { ...PROJECT, siteAddress: 'Fictional site', stateCode: '23' },
    unit: null, lead: null, quotation: null, channelPartner: null, receipts: [], commission: null, stages: [],
    extras: extras.map((e) => ({ ...e, bookingId: id })),
    extrasAgreedPaise: extras.filter((e) => e.status === 'agreed').reduce((s, e) => s + e.amountPaise, 0),
    money: { agreementValuePaise: 300_000_000, gstPaise: 54_000_000, contractTotalPaise: 354_000_000,
      demandedPaise: 0, receivedPaise: 0, advanceHeldPaise: 0, adjustedPaise: 0, outstandingPaise: 0, collectedPaise: 0 },
  };
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
  );
});

const card = async () => screen.findByRole('region', { name: 'Client extras' });

it("WhatsApp opens the client's number", async () => {
  const b = booking([extra()]);
  server.use(http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)));
  renderApp('/bookings/' + b.id);
  const link = within(await card()).getByRole('link', { name: 'Send to client on WhatsApp' });
  const href = link.getAttribute('href')!;
  expect(href.startsWith('https://wa.me/919876543210?text=Dear')).toBe(true);
  expect(decodeURIComponent(href)).toContain('Extra cost ₹85,000 + GST. Please reply YES to confirm.');
  expect(decodeURIComponent(href)).not.toMatch(/costRate|margin|Margin/);
  expect(within(await card()).getByText('Waiting for the client')).toBeTruthy();
});

it('no demand until the client agreed, then the reply is filed and the demand raised', async () => {
  let b = booking([extra()]);
  const e = b.extras![0]!;
  const docId = newId();
  const sent: Record<string, unknown> = {};
  server.use(
    http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)),
    http.post('/api/dms/documents', async ({ request }) => {
      sent.upload = request.headers.get('content-type');
      return HttpResponse.json({ id: docId }, { status: 201 });
    }),
    http.post(`/api/booking-extras/${e.id}/agree`, async ({ request }) => {
      sent.agree = await request.json();
      b = { ...b, extras: [{ ...e, status: 'agreed', agreedAt: '2026-12-21T05:00:00.000Z', agreedNote: 'Client replied YES', agreedDocumentId: docId }], extrasAgreedPaise: e.amountPaise };
      return HttpResponse.json(b.extras![0]);
    }),
    http.post(`/api/booking-extras/${e.id}/demand`, () => HttpResponse.json({ code: 'EXTRA_ALREADY_DEMANDED', message: ERROR_MESSAGES.EXTRA_ALREADY_DEMANDED }, { status: 409 })),
  );
  renderApp('/bookings/' + b.id);
  const c = await card();
  expect(within(c).queryByRole('button', { name: 'Raise demand' })).toBeNull();
  await userEvent.click(within(c).getByRole('button', { name: 'Client agreed' }));
  const dialog = await screen.findByRole('dialog', { name: 'Did the client agree to extra 1?' });
  const save = within(dialog).getByRole('button', { name: 'Record agreement' });
  await userEvent.type(within(dialog).getByLabelText('How did the client agree?'), 'Client replied YES');
  expect(save).toHaveProperty('disabled', true);
  const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'reply.jpg', { type: 'image/jpeg' });
  await userEvent.upload(within(dialog).getByLabelText("Screenshot of the client's reply"), file);
  await userEvent.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sent.upload).toMatch(/^multipart\/form-data/);
  expect(sent.agree).toEqual({ note: 'Client replied YES', documentId: docId });

  await userEvent.click(within(await card()).getByRole('button', { name: 'Raise demand' }));
  const demand = await screen.findByRole('dialog', { name: 'Raise the demand for extra 1' });
  expect(within(demand).getByText(/₹85,000 \+ GST ₹15,300/)).toBeTruthy();
  await userEvent.click(within(demand).getByRole('button', { name: 'Create demand' }));
  await within(demand).findByText(ERROR_MESSAGES.EXTRA_ALREADY_DEMANDED);
  expectEachMessageOnce(document.body);
});

it('shows what the client agreed and withdraws a proposed extra', async () => {
  let b = booking([extra({ extraNo: 2, description: 'Higher parapet', amountPaise: 2_000_000 }), extra({ status: 'agreed', agreedAt: '2026-12-21T05:00:00.000Z', amountPaise: 8_500_000 })]);
  server.use(
    http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)),
    http.post(`/api/booking-extras/${b.extras![0]!.id}/withdraw`, () => {
      b = { ...b, extras: [{ ...b.extras![0]!, status: 'withdrawn', withdrawnReason: 'Client changed mind' }, b.extras![1]!] };
      return HttpResponse.json(b.extras![0]);
    }),
  );
  renderApp('/bookings/' + b.id);
  const c = await card();
  expect(within(c).getByText('Extras agreed ₹85,000')).toBeTruthy();
  await userEvent.click(within(c).getAllByRole('button', { name: 'Withdraw' })[0]!);
  const dialog = await screen.findByRole('dialog', { name: 'Withdraw extra 2?' });
  await userEvent.type(within(dialog).getByLabelText('Why?'), 'Client changed mind');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Withdraw extra' }));
  expect(await within(await card()).findByText('Withdrawn: Client changed mind')).toBeTruthy();
  expectEachMessageOnce(document.body);
});

// Pass 12, 4.10 (found on the e2e run): the agree dialog reads /extras for the plan question; that
// read must not hide the booking's fresh extras afterwards, so the demand and its invoice show.
it('after the client agreed on a RERA project, the demand and its draft invoice show', async () => {
  let b = booking([extra()]);
  const e = b.extras![0]!;
  const docId = newId();
  const invoiceId = newId();
  server.use(
    http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)),
    http.get(`/api/bookings/${b.id}/extras`, () => HttpResponse.json({ asksPlanChange: true, extrasAgreedPaise: 0, extras: [e] })),
    http.post('/api/dms/documents', () => HttpResponse.json({ id: docId }, { status: 201 })),
    http.post(`/api/booking-extras/${e.id}/agree`, () => {
      b = { ...b, extras: [{ ...e, status: 'agreed', agreedAt: '2026-12-21T05:00:00.000Z', agreedNote: 'Client replied YES', agreedDocumentId: docId }], extrasAgreedPaise: e.amountPaise };
      return HttpResponse.json(b.extras![0]);
    }),
    http.post(`/api/booking-extras/${e.id}/demand`, () => {
      b = { ...b, extras: [{ ...b.extras![0]!, demandedAt: '2026-12-21T06:00:00.000Z', invoiceId, invoiceStatus: 'draft', invoiceTotalPaise: 10_030_000 }] };
      return HttpResponse.json({ id: invoiceId }, { status: 201 });
    }),
  );
  renderApp('/bookings/' + b.id);
  await userEvent.click(within(await card()).getByRole('button', { name: 'Client agreed' }));
  const dialog = await screen.findByRole('dialog', { name: 'Did the client agree to extra 1?' });
  await userEvent.type(within(dialog).getByLabelText('How did the client agree?'), 'Client replied YES');
  await userEvent.upload(within(dialog).getByLabelText("Screenshot of the client's reply"), new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'reply.jpg', { type: 'image/jpeg' }));
  const ask = await within(dialog).findByRole('radiogroup', { name: 'Does this change the sanctioned plan or specification?' });
  await userEvent.click(within(ask).getByRole('radio', { name: 'No' }));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Record agreement' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await userEvent.click(await within(await card()).findByRole('button', { name: 'Raise demand' }));
  const demand = await screen.findByRole('dialog', { name: 'Raise the demand for extra 1' });
  await userEvent.click(within(demand).getByRole('button', { name: 'Create demand' }));
  expect(await within(await card()).findByRole('link', { name: 'Draft invoice' })).toBeTruthy();
  expect(within(await card()).queryByRole('button', { name: 'Raise demand' })).toBeNull();
});
