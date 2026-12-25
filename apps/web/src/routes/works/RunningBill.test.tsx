import { CONFLICT_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import { runningBillPlan, serveBookingShell, worksBooking } from './billFixtures';

/** Pass 12, 2.2: raising a running bill from the measurement. Fictional names and rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

function serve(plan = runningBillPlan()) {
  const b = worksBooking({ id: plan.bookingId });
  serveBookingShell(server, b, 'accountant');
  server.use(http.get(`/api/bookings/${b.id}/running-bill/preview`, () => HttpResponse.json(plan)));
  return { b, plan };
}
const open = async (id: string) => {
  const r = renderApp(`/bookings/${id}/running-bill`);
  await screen.findByRole('heading', { name: 'Running bill 2' });
  return r;
};

describe('the running bill screen (2.2)', () => {
  it('the preview lists measured, billed before and this bill', async () => {
    const { b } = serve();
    const { container } = await open(b.id);
    const lines = screen.getByRole('list', { name: 'Lines of this bill' });
    const [paint, tiles] = within(lines).getAllByRole('listitem');
    expect(within(paint!).getByText('Agreed').nextSibling!.textContent).toBe('1,000 sq ft');
    expect(within(paint!).getByText('Measured').nextSibling!.textContent).toBe('650 sq ft');
    expect(within(paint!).getByText('Billed before').nextSibling!.textContent).toBe('400 sq ft');
    expect(within(paint!).getByText('This bill').nextSibling!.textContent).toBe('250 sq ft');
    expect(within(paint!).getByText('Amount').nextSibling!.textContent).toBe('₹3,000.00');
    expect(within(paint!).getByText('SAC 9954')).toBeTruthy();
    expect(tiles!.textContent).toContain('Over quoted by 70 sq ft: add an extra');
    expect(screen.getByText('Advance recovered').nextSibling!.textContent).toBe('− ₹1,500.00');
    expect(screen.getByText('Taxable value').nextSibling!.textContent).toBe('₹4,500.00');
    expect(screen.getByText('GST 18%').nextSibling!.textContent).toBe('₹810.00');
    expect(screen.getByText('Total').nextSibling!.textContent).toBe('₹5,310.00');
    expectEachMessageOnce(container);
  });

  it('Not signed by client asks for a reason', async () => {
    const { b } = serve();
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.post(`/api/bookings/${b.id}/running-bills`, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: newId(), billNo: 2, salesInvoiceId: newId() }, { status: 201 });
      }),
    );
    const { container } = await open(b.id);
    const sheets = screen.getByRole('list', { name: 'Sheets on this bill' });
    expect(within(sheets).getByText('JM/26-27/00002').closest('li')!.textContent).toContain('Not signed by client');
    expect(within(sheets).getByText('JM/26-27/00001').closest('li')!.textContent).toContain('Signed');
    const raise = screen.getByRole('button', { name: 'Raise bill' });
    expect((raise as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Why bill before the client signs?'), 'Client away, signs next visit');
    await userEvent.click(raise);
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toMatchObject({ billDate: todayIst(), unsignedReason: 'Client away, signs next visit' });
    expect(sent!.lines).toBeUndefined();
    expectEachMessageOnce(container);
  });

  it('390 px: lines as cards', async () => {
    vi.stubGlobal('innerWidth', 390);
    const { b } = serve();
    const { container } = await open(b.id);
    const lines = screen.getByRole('list', { name: 'Lines of this bill' });
    expect(within(lines).getAllByRole('listitem')).toHaveLength(2);
    expect(container.querySelector('table')).toBeNull();
    expect(container.innerHTML).not.toMatch(/min-w-\[/);
  });

  it('the request id is kept after a refusal', async () => {
    const plan = runningBillPlan({ sheets: [] });
    const { b } = serve(plan);
    const sent: Array<Record<string, unknown>> = [];
    server.use(
      http.post(`/api/bookings/${b.id}/running-bills`, async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ code: 'WORKS_BILL_REQUEST_CHANGED', message: CONFLICT_MESSAGES.WORKS_BILL_REQUEST_CHANGED }, { status: 409 });
      }),
    );
    const { container } = await open(b.id);
    await userEvent.click(screen.getByRole('button', { name: 'Raise bill' }));
    expect(await screen.findByText(CONFLICT_MESSAGES.WORKS_BILL_REQUEST_CHANGED)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Raise bill' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1]!.requestId).toBe(sent[0]!.requestId);
    expectEachMessageOnce(container);
  });
});
