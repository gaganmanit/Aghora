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
import type { BookingDetail } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function booking(): BookingDetail {
  return {
    id: newId(), bookingNo: 'BK/26-27/001', kind: 'unit', projectId: PROJECT.id,
    unitId: null, clientPartyId: newId(), leadId: null, quotationId: null, tier: null,
    channelPartnerId: null, stage: 'booked', bookingDate: todayIst(), holdUntil: null,
    agreementDate: todayIst(), agreementValuePaise: 100_000, gstBps: 500,
    tokenAmountPaise: null, registeredOn: null, notes: null, cancelledAt: null,
    cancelReason: null, createdAt: '2026-12-12T05:00:00.000Z',
    client: { id: newId(), name: 'Fictional buyer', phone: null, address: null, gstin: null, pan: null, stateCode: '23' },
    project: { ...PROJECT, siteAddress: 'Fictional site', stateCode: '23' },
    unit: null, lead: null, quotation: null, channelPartner: null, receipts: [], commission: null,
    stages: [{
      id: newId(), lineNo: 1, name: 'Plinth', bps: 10000, amountPaise: 100_000,
      gstPaise: 5_000, dueDate: null, demandedAt: '2026-12-12T05:00:00.000Z',
      invoiceId: newId(), invoiceNo: 'SI/26-27/0001', invoiceStatus: 'cancelled',
      invoiceDate: todayIst(), invoiceTotalPaise: 105_000, state: 'pending',
    }],
    money: { agreementValuePaise: 100_000, gstPaise: 5_000, contractTotalPaise: 105_000,
      demandedPaise: 0, receivedPaise: 0, advanceHeldPaise: 0, adjustedPaise: 0, outstandingPaise: 0, collectedPaise: 0 },
  };
}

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

it('keeps the cancelled invoice accessible and lets the accountant create its replacement demand', async () => {
  const b = booking();
  const oldInvoice = b.stages[0]!.invoiceId!;
  const replacement = newId();
  server.use(
    http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)),
    http.post('/api/bookings/' + b.id + '/stages/' + b.stages[0]!.id + '/demand', () => {
      b.stages[0] = { ...b.stages[0]!, invoiceId: replacement, invoiceNo: null, invoiceStatus: 'draft', state: 'demanded' };
      return HttpResponse.json({ invoiceId: replacement }, { status: 201 });
    }),
  );
  renderApp('/bookings/' + b.id);
  const oldLink = await screen.findByRole('link', { name: 'SI/26-27/0001' });
  expect(oldLink).toHaveProperty('href', expect.stringContaining('/invoices/' + oldInvoice));
  expect(screen.getByText('Cancelled', { exact: true })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Raise demand' }));
  const dialog = await screen.findByRole('dialog', { name: 'Raise the Plinth demand' });
  expect(within(dialog).getByText(/₹1,000.00 \+ GST ₹50.00/)).toBeTruthy();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create demand' }));
  const replacementLink = await screen.findByRole('link', { name: 'Draft invoice' });
  expect(replacementLink).toHaveProperty('href', expect.stringContaining('/invoices/' + replacement));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByRole('button', { name: 'Raise demand' })).toBeNull();
});

it.each(['draft', 'submitted', 'verified', 'posted'] as const)('offers no replacement while the stage invoice is %s', async (status) => {
  const b = booking();
  b.stages[0] = { ...b.stages[0]!, invoiceStatus: status, state: status === 'posted' ? 'invoiced' : 'demanded' };
  server.use(http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)));
  renderApp('/bookings/' + b.id);
  expect(await screen.findByRole('link', { name: 'SI/26-27/0001' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Raise demand' })).toBeNull();
});

it.each(['cancelled booking', 'manager access'] as const)('keeps the old invoice readable without offering demand for %s', async (scenario) => {
  const b = booking();
  if (scenario === 'cancelled booking') b.stage = 'cancelled';
  else server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))));
  server.use(http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)));
  renderApp('/bookings/' + b.id);
  expect(await screen.findByRole('link', { name: 'SI/26-27/0001' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Raise demand' })).toBeNull();
});

// Pass 7, 2.5: a stage the site has not recorded as done asks why before the demand.
it('asks why when the site has not done the stage, and sends the reason', async () => {
  const b = booking();
  b.stages[0] = { ...b.stages[0]!, invoiceId: null, invoiceNo: null, invoiceStatus: null, demandedAt: null, siteDone: null };
  let sent: unknown;
  server.use(
    http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)),
    http.post('/api/bookings/' + b.id + '/stages/' + b.stages[0]!.id + '/demand', async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({ invoiceId: newId() }, { status: 201 });
    }),
  );
  renderApp('/bookings/' + b.id);
  expect(await screen.findByText('Not done on site yet')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Raise demand' }));
  const dialog = await screen.findByRole('dialog', { name: 'Raise the Plinth demand' });
  expect(within(dialog).getByText('The site has not recorded this stage as done. Say why you are raising it now.')).toBeTruthy();
  const create = within(dialog).getByRole('button', { name: 'Create demand' });
  expect(create).toHaveProperty('disabled', true);
  await userEvent.type(within(dialog).getByLabelText('Why raise it now?'), 'Client asked for the bill early');
  expect(create).toHaveProperty('disabled', false);
  await userEvent.click(create);
  await waitFor(() => expect(sent).toMatchObject({ earlyReason: 'Client asked for the bill early' }));
});

it('shows when the site did the stage and needs no reason', async () => {
  const b = booking();
  b.stages[0] = { ...b.stages[0]!, invoiceId: null, invoiceNo: null, invoiceStatus: null, demandedAt: null, siteDone: { source: 'milestone', date: '2026-12-14' } };
  server.use(http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)));
  renderApp('/bookings/' + b.id);
  expect(await screen.findByText('Done on site 14 Dec')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Raise demand' }));
  const dialog = await screen.findByRole('dialog', { name: 'Raise the Plinth demand' });
  expect(within(dialog).queryByLabelText('Why raise it now?')).toBeNull();
  expect(within(dialog).getByRole('button', { name: 'Create demand' })).toHaveProperty('disabled', false);
});

it('says once why a reason is needed when the server refuses an early demand', async () => {
  const b = booking();
  b.stages[0] = { ...b.stages[0]!, invoiceId: null, invoiceNo: null, invoiceStatus: null, demandedAt: null, siteDone: null };
  server.use(
    http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)),
    http.post('/api/bookings/' + b.id + '/stages/' + b.stages[0]!.id + '/demand', () =>
      HttpResponse.json({ code: 'STAGE_NOT_DONE_ON_SITE', message: ERROR_MESSAGES.STAGE_NOT_DONE_ON_SITE }, { status: 422 })),
  );
  renderApp('/bookings/' + b.id);
  await userEvent.click(await screen.findByRole('button', { name: 'Raise demand' }));
  const dialog = await screen.findByRole('dialog', { name: 'Raise the Plinth demand' });
  await userEvent.type(within(dialog).getByLabelText('Why raise it now?'), 'Fictional early reason');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create demand' }));
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create demand' })).toHaveProperty('disabled', false));
  expect(within(dialog).queryByRole('alert')).toBeNull();
  expectEachMessageOnce(dialog);
});
