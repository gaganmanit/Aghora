import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { serveBookingShell, worksBooking } from '../works/billFixtures';

/** Pass 12, 3.2: agreeing an extra on a RERA project asks whether it changes the sanctioned plan. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

it('yes without the papers is refused, and the refusal shows once', async () => {
  const reply = { id: newId(), title: 'Client reply YES (fictional)', partyId: null as string | null, category: 'client' };
  const b = worksBooking({
    stage: 'booked',
    agreementDate: '2026-12-16',
    extras: [{ id: newId(), bookingId: 'b', extraNo: 1, description: 'Extra room on the terrace', amountPaise: 45_000_000, status: 'proposed', agreedNote: null, agreedBy: null, agreedAt: null, agreedDocumentId: null, agreedDocumentTitle: null, withdrawnReason: null, demandedAt: null, invoiceId: null, invoiceNo: null, invoiceStatus: null, invoiceTotalPaise: null, createdAt: '2026-12-20T05:00:00.000Z', updatedAt: '2026-12-20T05:00:00.000Z' }],
  });
  reply.partyId = b.client.id;
  serveBookingShell(server, b, 'manager');
  let sent: Record<string, unknown> | null = null;
  server.use(
    http.get(`/api/bookings/${b.id}/extras`, () => HttpResponse.json({ asksPlanChange: true, extrasAgreedPaise: 0, extras: [] })),
    http.get('/api/dms/documents', () => HttpResponse.json([reply])),
    http.post(`/api/booking-extras/${b.extras![0]!.id}/agree`, async ({ request }) => {
      sent = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ code: 'EXTRA_PLAN_CHANGE_PAPERS', message: ERROR_MESSAGES.EXTRA_PLAN_CHANGE_PAPERS }, { status: 422 });
    }),
  );
  renderApp(`/bookings/${b.id}`);
  const card = await screen.findByRole('region', { name: 'Client extras' });
  await userEvent.click(within(card).getByRole('button', { name: 'Client agreed' }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.type(within(dialog).getByLabelText('How did the client agree?'), 'Replied YES on WhatsApp');
  await userEvent.selectOptions(await within(dialog).findByLabelText('Or choose a reply already in Documents'), reply.id);
  const ask = await within(dialog).findByRole('radiogroup', { name: 'Does this change the sanctioned plan or specification?' });
  expect((within(dialog).getByRole('button', { name: 'Record agreement' }) as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(within(ask).getByRole('radio', { name: 'Yes' }));
  expect(within(dialog).getByLabelText("Allottee's signed consent")).toBeTruthy();
  expect(within(dialog).getByText('Section 14(2) of RERA: RERA consultant to confirm.')).toBeTruthy();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Record agreement' }));
  await waitFor(() => expect(sent).not.toBeNull());
  expect(sent).toMatchObject({ planChange: true, consentDocumentId: null, architectNoteDocumentId: null });
  expect(await within(dialog).findByText(ERROR_MESSAGES.EXTRA_PLAN_CHANGE_PAPERS)).toBeTruthy();
  expectEachMessageOnce(dialog);
});
