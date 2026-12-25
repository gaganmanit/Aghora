import { ERROR_MESSAGES, type JobLine, type TradeRate } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { runningBillPlan, serveBookingShell, worksBooking } from '../works/billFixtures';

/** Pass 12, 3.1: an extra by quantity, and Add extra for the excess. Fictional names and rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const TILES: TradeRate = {
  id: newId(), trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', costRatePaise: 3_000, sellRatePaise: 4_500,
  marginBps: 3333, sac: '995454', gstBps: 1800, active: true, updatedAt: '2026-12-20T05:00:00.000Z',
};

function jobLine(p: Partial<JobLine>): JobLine {
  return {
    id: newId(), lineNo: 1, source: 'quoted', trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000.000', agreedQty: '1000.000',
    ratePaise: 1_200, costRatePaise: null, sac: null, gstBps: 1800, amountPaise: 1_200_000, quotationLineId: newId(), extraLineId: null, ...p,
  };
}

function serve(lines: JobLine[] = [jobLine({})]) {
  const b = worksBooking({ stage: 'booked', agreementDate: '2026-12-16' });
  serveBookingShell(server, b, 'accountant');
  server.use(
    http.get('/api/trade-rates', () => HttpResponse.json([TILES])),
    http.get(`/api/bookings/${b.id}/job-lines`, () => HttpResponse.json(lines)),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
  );
  return b;
}

describe('an extra by quantity (3.1)', () => {
  it('Add from the rate list fills unit and rate', async () => {
    const b = serve();
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.post(`/api/bookings/${b.id}/extras`, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ code: 'EXTRA_NOT_ABOVE_ZERO', message: ERROR_MESSAGES.EXTRA_NOT_ABOVE_ZERO }, { status: 422 });
      }),
    );
    const { container } = renderApp(`/bookings/${b.id}`);
    const card = await screen.findByRole('region', { name: 'Client extras' });
    await userEvent.click(within(card).getByRole('button', { name: 'Add extra' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: 'By quantity' }).getAttribute('aria-checked')).toBe('true');
    await userEvent.type(within(dialog).getByLabelText('What is the extra work?'), 'Store room flooring');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add from the rate list' }));
    await waitFor(() => expect(within(dialog).getAllByRole('option', { name: /Vitrified tile flooring/ }).length).toBe(1));
    await userEvent.selectOptions(within(dialog).getByLabelText('Line from the rate list'), TILES.id);
    const row = within(dialog).getByRole('listitem', { name: 'Extra line 1' });
    expect((within(row).getByLabelText('Description') as HTMLInputElement).value).toBe('Vitrified tile flooring');
    expect((within(row).getByLabelText('Rate') as HTMLInputElement).value).toBe('45.00');
    expect(within(row).getByText('per sq ft')).toBeTruthy();
    await userEvent.type(within(row).getByLabelText('Quantity'), '20');
    expect(within(row).getByText('₹900')).toBeTruthy();
    expect(within(dialog).getByText('Extra before GST: ₹900')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add extra' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toEqual({ description: 'Store room flooring', lines: [{ tradeRateId: TILES.id, description: 'Vitrified tile flooring', qty: '20', ratePaise: 4_500 }] });
    expect(await within(dialog).findByText(ERROR_MESSAGES.EXTRA_NOT_ABOVE_ZERO)).toBeTruthy();
    expectEachMessageOnce(container);
    expectEachMessageOnce(dialog);
  });

  it('Add extra for the excess opens a prefilled extra', async () => {
    const plan = runningBillPlan();
    const tiles = plan.lines[1]!;
    const b = serve([jobLine({ id: plan.lines[0]!.jobLineId }), jobLine({ id: tiles.jobLineId, lineNo: 2, trade: 'flooring_tiling', description: 'Floor tiles, laying only', qty: '100.000', agreedQty: '100.000', ratePaise: 3_000 })]);
    server.use(http.get(`/api/bookings/${plan.bookingId}/running-bill/preview`, () => HttpResponse.json(plan)));
    serveBookingShell(server, worksBooking({ id: plan.bookingId }), 'accountant');
    server.use(http.get(`/api/bookings/${plan.bookingId}/job-lines`, () => HttpResponse.json([jobLine({ id: tiles.jobLineId, lineNo: 2, trade: 'flooring_tiling', description: 'Floor tiles, laying only', qty: '100.000', agreedQty: '100.000', ratePaise: 3_000 })])));
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.post(`/api/bookings/${plan.bookingId}/extras`, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
    );
    void b;
    const { container } = renderApp(`/bookings/${plan.bookingId}/running-bill`);
    await screen.findByRole('heading', { name: 'Running bill 2' });
    const lines = screen.getByRole('list', { name: 'Lines of this bill' });
    const [, tileCard] = within(lines).getAllByRole('listitem');
    await userEvent.click(within(tileCard!).getByRole('button', { name: 'Add extra for the excess' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add extra for the excess' });
    await waitFor(() => expect((within(dialog).getByLabelText('What is the extra work?') as HTMLInputElement).value).toBe('Floor tiles, laying only (excess over the quotation)'));
    expect((within(dialog).getByLabelText('Excess quantity') as HTMLInputElement).value).toBe('70');
    expect(within(dialog).getByText('Extra before GST: ₹2,100')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add extra' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toEqual({
      description: 'Floor tiles, laying only (excess over the quotation)',
      lines: [{ trade: 'flooring_tiling', unit: 'sqft', description: 'Floor tiles, laying only (excess over the quotation)', qty: '70', ratePaise: 3_000 }],
    });
    expectEachMessageOnce(container);
  });

  it('the agreed lines show unit, quantity and rate, and no demand by measurement', async () => {
    const b = worksBooking({
      stage: 'booked',
      agreementDate: '2026-12-16',
      extras: [
        {
          id: newId(), bookingId: 'b', extraNo: 1, description: 'Store room flooring', amountPaise: 30_000, status: 'agreed', agreedNote: 'YES on WhatsApp', agreedBy: newId(), agreedAt: '2026-12-20T05:00:00.000Z',
          agreedDocumentId: newId(), agreedDocumentTitle: 'Reply', withdrawnReason: null, demandedAt: null, invoiceId: null, invoiceNo: null, invoiceStatus: null, invoiceTotalPaise: null,
          createdAt: '2026-12-20T05:00:00.000Z', updatedAt: '2026-12-20T05:00:00.000Z',
          lines: [
            { id: newId(), lineNo: 1, tradeRateId: TILES.id, reducesJobLineId: null, trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', qty: '20.000', ratePaise: 4_500, listRatePaise: 4_500, sac: '995454', gstBps: 1800, amountPaise: 90_000 },
            { id: newId(), lineNo: 2, tradeRateId: null, reducesJobLineId: newId(), trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '-50.000', ratePaise: 1_200, listRatePaise: null, sac: null, gstBps: 1800, amountPaise: -60_000 },
          ],
        } as never,
      ],
    });
    serveBookingShell(server, b, 'accountant');
    renderApp(`/bookings/${b.id}`);
    const card = await screen.findByRole('region', { name: 'Client extras' });
    const lines = await within(card).findByRole('list', { name: 'Extra lines' });
    expect(lines.textContent).toContain('Vitrified tile flooring: 20 sq ft at ₹45 = ₹900');
    expect(lines.textContent).toContain('Less Interior paint: 50 sq ft at ₹12 = − ₹600');
    expect(within(card).queryByRole('button', { name: 'Raise demand' })).toBeNull();
    expect(within(card).getByText("Billed with the job's lines on a running bill, once measured.")).toBeTruthy();
    expect(card.textContent).not.toMatch(/Our cost|margin/);
  });
});
