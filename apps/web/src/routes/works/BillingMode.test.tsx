import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { newId } from '../../test-fixtures';
import { serveBookingShell, worksBooking } from './billFixtures';

/** Pass 12, 2.1: a works booking's stage triggers and how it is billed. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('stage triggers and the billing mode (2.1)', () => {
  it('the stage shows its trigger', async () => {
    const b = worksBooking();
    serveBookingShell(server, b, 'accountant');
    let sent: unknown = null;
    server.use(
      http.put(`/api/bookings/${b.id}/stages/${b.stages[0]!.id}/works-trigger`, async ({ request }) => {
        sent = await request.json();
        b.stages[0] = { ...b.stages[0]!, worksTrigger: 'on_booking', siteDone: { source: 'booking', date: b.bookingDate } };
        return HttpResponse.json(b);
      }),
    );
    const { container } = renderApp(`/bookings/${b.id}`);
    const schedule = await screen.findByRole('list', { name: 'Payment stages' });
    const [start, done] = within(schedule).getAllByRole('listitem');
    expect(start!.textContent).toContain('Done when: On the first day of work (attendance, measurement or daily report)');
    expect(start!.textContent).toContain('Done on site 20 Dec (attendance)');
    expect(done!.textContent).toContain('Done when: When every line is measured');
    expect(done!.textContent).toContain('Billed by running bills');
    expect(within(done!).queryByRole('button', { name: 'Raise demand' })).toBeNull();
    await userEvent.click(within(start!).getByRole('button', { name: 'Change Done when for Start of work' }));
    const dialog = await screen.findByRole('dialog', { name: 'Start of work: done when' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Done when'), 'on_booking');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual({ trigger: 'on_booking' });
    expectEachMessageOnce(container);
  });

  it('the mode card offers Change only while allowed', async () => {
    const b = worksBooking();
    serveBookingShell(server, b, 'manager');
    let sent: unknown = null;
    server.use(
      http.put(`/api/bookings/${b.id}/billing-mode`, async ({ request }) => {
        sent = await request.json();
        Object.assign(b, { billing: { mode: 'stages', canChange: false, lockedBy: 'The On completion stage is already demanded' } });
        return HttpResponse.json(b);
      }),
    );
    const { container } = renderApp(`/bookings/${b.id}`);
    const card = await screen.findByRole('region', { name: 'Billing: by measurement' });
    await userEvent.click(within(card).getByRole('button', { name: 'Change' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bill this job by stages?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Bill by stages' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual({ mode: 'stages' });
    const locked = await screen.findByRole('region', { name: 'Billing: by stages' });
    expect(within(locked).queryByRole('button', { name: 'Change' })).toBeNull();
    expect(within(locked).getByRole('status').textContent).toBe(ERROR_MESSAGES.BILLING_MODE_LOCKED('The On completion stage is already demanded'));
    expectEachMessageOnce(container);
  });

  it('review C-1: a stage demanded before the ERP holds the mode with its own sentence', async () => {
    const message = ERROR_MESSAGES.BILLING_MODE_BEFORE_ERP('On completion');
    const b = worksBooking({ billing: { mode: 'stages', canChange: false, lockedBy: 'The On completion stage was demanded before the ERP', lockedMessage: message } });
    serveBookingShell(server, b, 'manager');
    const { container } = renderApp(`/bookings/${b.id}`);
    const card = await screen.findByRole('region', { name: 'Billing: by stages' });
    expect(within(card).queryByRole('button', { name: 'Change' })).toBeNull();
    expect(within(card).getByRole('status').textContent).toBe(message);
    expectEachMessageOnce(container);
  });

  it('re-review N-1: once the final account is signed, no stage or extra by quantity offers Raise demand', async () => {
    const extra = (extraNo: number, description: string, amountPaise: number, lines: unknown[]) => ({
      id: newId(), bookingId: 'b', extraNo, description, amountPaise, status: 'agreed', agreedNote: 'YES on WhatsApp', agreedBy: newId(), agreedAt: '2026-12-20T05:00:00.000Z',
      agreedDocumentId: newId(), agreedDocumentTitle: 'Reply', withdrawnReason: null, demandedAt: null, invoiceId: null, invoiceNo: null, invoiceStatus: null, invoiceTotalPaise: null,
      createdAt: '2026-12-20T05:00:00.000Z', updatedAt: '2026-12-20T05:00:00.000Z', lines,
    });
    const b = worksBooking({
      stage: 'booked',
      agreementDate: '2026-12-16',
      billing: { mode: 'stages', canChange: false, lockedBy: 'The final account by trade is signed', lockedMessage: ERROR_MESSAGES.BILLING_MODE_SIGNED, finalAccountSigned: true },
      extras: [
        extra(1, 'Store room flooring', 90_000, [
          { id: newId(), lineNo: 1, tradeRateId: null, reducesJobLineId: null, trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', qty: '20.000', ratePaise: 4_500, listRatePaise: null, sac: '995454', gstBps: 1800, amountPaise: 90_000 },
        ]),
        extra(2, 'Gate painting', 250_000, []),
      ] as never,
    });
    serveBookingShell(server, b, 'accountant');
    const { container } = renderApp(`/bookings/${b.id}`);
    const schedule = await screen.findByRole('list', { name: 'Payment stages' });
    for (const stage of within(schedule).getAllByRole('listitem')) {
      expect(stage.textContent).toContain('On the final account');
      expect(within(stage).queryByRole('button', { name: 'Raise demand' })).toBeNull();
    }
    expect(screen.getByText('The final account by trade is signed: it bills the rest of the job.')).toBeTruthy();
    const card = await screen.findByRole('region', { name: 'Client extras' });
    const [byQty, lump] = within(card).getAllByRole('listitem').filter((li) => li.parentElement?.parentElement === card || li.textContent?.startsWith('Extra'));
    expect(byQty!.textContent).toContain("Billed with the job's lines on the final account.");
    expect(within(byQty!).queryByRole('button', { name: 'Raise demand' })).toBeNull();
    expect(within(byQty!).queryByRole('button', { name: 'Withdraw' })).toBeNull();
    // A lump sum is never on the final bill: its own demand is how it is billed.
    expect(within(lump!).getByRole('button', { name: 'Raise demand' })).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
