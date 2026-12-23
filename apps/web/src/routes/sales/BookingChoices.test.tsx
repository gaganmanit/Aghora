import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import type { BookingChoice, BookingDetail } from './types';

/** Pass 9, 2.5: the client's choices of tiles, fittings and paint, with dates and allowances. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let b: BookingDetail;
let list: BookingChoice[];
let calls: Array<{ path: string; body: unknown }>;
const REPLY = { id: newId(), title: 'Client reply: Kajaria 2x2 at ₹60', partyId: '', category: 'client' };
const NEEDS_REPLY = "File the client's WhatsApp reply in Documents first, then choose it here.";

function choice(lineNo: number, name: string, over: Partial<BookingChoice> = {}): BookingChoice {
  return {
    id: newId(), bookingId: b.id, lineNo, name, spec: null, neededBy: null, allowanceRatePaise: null, allowanceUnit: null, qty: null, status: 'open',
    choice: null, chosenRatePaise: null, replyDocumentId: null, replyDocumentTitle: null, extraId: null, extraNo: null, extraStatus: null, chosenAt: null, upgradePaise: null,
    ...over,
  };
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  b = turnkeyBooking();
  REPLY.partyId = b.client.id;
  list = [];
  calls = [];
  const record = async (path: string, request: Request) => calls.push({ path, body: await request.json() });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/accounts', () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.get(`/api/bookings/${b.id}/choices`, () => HttpResponse.json(list)),
    http.get('/api/dms/documents', () => HttpResponse.json([REPLY])),
    http.post(`/api/bookings/${b.id}/choices/start`, () => {
      list = [
        choice(1, 'Flooring tiles', { spec: 'Vitrified tiles, allowance ₹65 per sq ft', allowanceRatePaise: 6500, allowanceUnit: 'sq ft' }),
        choice(2, 'Sanitary and CP fittings', { spec: 'Cera or Hindware Italian sanitary ware' }),
        choice(3, 'Electrical'), choice(4, 'Paint'), choice(5, 'Doors and windows'),
      ];
      return HttpResponse.json(list, { status: 201 });
    }),
    http.put('/api/booking-choices/:id', async ({ request, params }) => {
      const body = (await request.clone().json()) as Partial<BookingChoice>;
      await record(`PUT ${String(params.id)}`, request);
      list = list.map((c) => (c.id === params.id ? { ...c, ...body, qty: body.qty ? `${body.qty}.000` : null } : c));
      return HttpResponse.json(list.find((c) => c.id === params.id));
    }),
    http.post('/api/booking-choices/:id/choose', async ({ request, params }) => {
      const body = (await request.clone().json()) as { choice: string; chosenRatePaise: number; replyDocumentId: string };
      await record(`choose ${String(params.id)}`, request);
      list = list.map((c) => (c.id === params.id ? { ...c, status: 'chosen', choice: body.choice, chosenRatePaise: body.chosenRatePaise, replyDocumentId: REPLY.id, replyDocumentTitle: REPLY.title, upgradePaise: 2_700_000 } : c));
      return HttpResponse.json(list.find((c) => c.id === params.id));
    }),
    http.post(`/api/bookings/${b.id}/extras`, async ({ request }) => {
      const body = (await request.clone().json()) as { choiceId: string };
      await record('extra', request);
      const extraId = newId();
      list = list.map((c) => (c.id === body.choiceId ? { ...c, extraId, extraNo: 1, extraStatus: 'proposed' } : c));
      return HttpResponse.json({ id: extraId }, { status: 201 });
    }),
  );
});

it('starts the choices, sets a date and an allowance, records the choice with the reply, and bills the upgrade', async () => {
  const { container } = renderApp(`/bookings/${b.id}`);
  const card = await screen.findByRole('region', { name: 'Client choices' });
  await userEvent.click(await within(card).findByRole('button', { name: 'Start client choices' }));
  expect(await within(card).findByText('Vitrified tiles, allowance ₹65 per sq ft')).toBeTruthy();
  expect(within(card).getAllByText('Waiting for the client')).toHaveLength(5);

  await userEvent.click(within(card).getByRole('button', { name: 'Edit Flooring tiles' }));
  let dialog = await screen.findByRole('dialog', { name: 'Flooring tiles' });
  await userEvent.type(within(dialog).getByLabelText('Needed by'), '2027-02-10');
  await userEvent.type(within(dialog).getByLabelText('Quantity'), '1800');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls.map((c) => c.body)).toEqual([{ name: 'Flooring tiles', neededBy: '2027-02-10', allowanceRatePaise: 6500, allowanceUnit: 'sq ft', qty: '1800' }]));
  expect(await within(card).findByText(/Needed by 10 Feb 2027/)).toBeTruthy();
  expect(within(card).getByText(/Allowance ₹65 per sq ft × 1,800 sq ft/)).toBeTruthy();

  await userEvent.click(within(card).getByRole('button', { name: 'Client chose Flooring tiles' }));
  dialog = await screen.findByRole('dialog', { name: 'What did the client choose for flooring tiles?' });
  await userEvent.type(within(dialog).getByLabelText('What the client chose'), 'Kajaria 2x2 ft vitrified, ivory');
  await userEvent.type(within(dialog).getByLabelText('Rate per sq ft'), '80');
  expect(within(dialog).getByText('Over the allowance by ₹27,000 + GST')).toBeTruthy();
  const record = within(dialog).getByRole('button', { name: 'Record choice' }) as HTMLButtonElement;
  expect(record.disabled).toBe(true);
  expect(within(dialog).getByText(NEEDS_REPLY)).toBeTruthy();
  await userEvent.selectOptions(within(dialog).getByLabelText('Or choose a reply already in Documents'), REPLY.id);
  await userEvent.click(record);
  await waitFor(() => expect(calls.at(-1)!.body).toEqual({ choice: 'Kajaria 2x2 ft vitrified, ivory', chosenRatePaise: 8000, replyDocumentId: REPLY.id }));
  expect(await within(card).findByText('Over the allowance by ₹27,000 + GST')).toBeTruthy();

  await userEvent.click(within(card).getByRole('button', { name: 'Add the difference as a client extra' }));
  dialog = await screen.findByRole('dialog', { name: 'Add an extra' });
  expect((within(dialog).getByLabelText('What is the extra work?') as HTMLInputElement).value).toBe('Flooring tiles upgrade: Kajaria 2x2 ft vitrified, ivory');
  expect((within(dialog).getByLabelText('Amount before GST') as HTMLInputElement).value).toBe('27000.00');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add extra' }));
  await waitFor(() => expect(calls.at(-1)).toEqual({ path: 'extra', body: { description: 'Flooring tiles upgrade: Kajaria 2x2 ft vitrified, ivory', amountPaise: 2_700_000, choiceId: list[0]!.id } }));
  expect(await within(card).findByText('Billed as extra 1')).toBeTruthy();
  expect(within(card).queryByRole('button', { name: 'Add the difference as a client extra' })).toBeNull();
  expectEachMessageOnce(container);
});

it('a supervisor never sees the card', async () => {
  server.use(http.get('/api/me', () => HttpResponse.json(user('supervisor'))));
  renderApp(`/bookings/${b.id}`);
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Client choices' })).toBeNull());
});
