import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { ERROR_MESSAGES } from '@aghora/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { BOOKING_ID, PAINT_LINE, SCOPE, serveShell, sheet } from './worksFixtures';

/** Pass 12, 1.4: a supervisor records the client's measurement on the job's lines. Fictional names. */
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

async function openForm() {
  const view = renderApp(`/jobs/${BOOKING_ID}/measure`);
  await screen.findByRole('heading', { name: 'Measure the work' });
  // The job's lines come with the page; each line is its own region.
  await screen.findByRole('region', { name: 'Line 1 · Interior paint' });
  return view;
}

async function measurePaint(length = '20', height = '10') {
  const paint = screen.getByRole('region', { name: 'Line 1 · Interior paint' });
  await userEvent.click(within(paint).getByRole('button', { name: 'Add a row to line 1' }));
  await userEvent.type(within(paint).getByLabelText('Line 1 row 1 place'), 'Bedroom 2');
  await userEvent.type(within(paint).getByLabelText('Line 1 row 1 length'), length);
  await userEvent.type(within(paint).getByLabelText('Line 1 row 1 height'), height);
  return paint;
}

describe('the client measurement form (Pass 12, 1.4)', () => {
  it('done so far shows for each line', async () => {
    serveShell(server);
    const { container } = await openForm();
    const paint = screen.getByRole('region', { name: 'Line 1 · Interior paint' });
    expect(within(paint).getByText('Done so far 900 of 1,450 sq ft')).toBeTruthy();
    const tiles = screen.getByRole('region', { name: 'Line 2 · Vitrified tiles, laying only' });
    expect(within(tiles).getByText('Done so far 0 of 400 sq ft')).toBeTruthy();
    // Past the agreed quantity: the note asks the office for an extra.
    await measurePaint('60', '10');
    expect(await within(paint).findByText('Over quoted: ask the office to add an extra')).toBeTruthy();
    expect(container.textContent).not.toContain('₹');
    expectEachMessageOnce(container);
  });

  it('a line measured already does not repeat its quoted rows', async () => {
    serveShell(server);
    server.use(
      http.get('/api/bookings/:id/job-measurements/start-rows', () =>
        HttpResponse.json([{ jobLineId: PAINT_LINE, place: 'Hall', nos: '1.000', length: '12.000', breadth: null, height: '10.000', qty: '120.000', deduction: false }]),
      ),
    );
    await openForm();
    // Line 1 already has 900 sq ft verified, so its quoted rows are not repeated.
    expect(screen.queryByLabelText('Line 1 row 1 place')).toBeNull();
  });

  it('a line with nothing measured starts from its quoted rows', async () => {
    serveShell(server);
    server.use(
      http.get('/api/jobs/:id/scope', () => HttpResponse.json({ ...SCOPE, lines: SCOPE.lines.map((l) => ({ ...l, measuredQty: '0.000', waitingQty: '0.000' })) })),
      http.get('/api/bookings/:id/job-measurements/start-rows', () =>
        HttpResponse.json([{ jobLineId: PAINT_LINE, place: 'Hall', nos: '1.000', length: '12.000', breadth: null, height: '10.000', qty: '120.000', deduction: false }]),
      ),
    );
    await openForm();
    expect((screen.getByLabelText('Line 1 row 1 place') as HTMLInputElement).value).toBe('Hall');
    expect(screen.getByLabelText('Line 1 measured total').textContent).toBe('120 sq ft');
  });

  it('390 px: rows as cards, no sideways scroll', async () => {
    vi.stubGlobal('innerWidth', 390);
    serveShell(server);
    const { container } = await openForm();
    const paint = await measurePaint();
    const rows = within(paint).getByRole('list', { name: 'Rows of line 1' });
    expect(within(rows).getAllByRole('listitem').map((r) => r.getAttribute('aria-label'))).toEqual(['Row 1']);
    expect(container.querySelector('table')).toBeNull();
    expect(container.innerHTML).not.toMatch(/min-w-\[/);
    expect(within(paint).getByLabelText('Line 1 measured total').textContent).toBe('200 sq ft');
  });

  it('the request id is kept after a refusal', async () => {
    serveShell(server);
    const sent: Array<Record<string, any>> = [];
    server.use(
      http.post('/api/job-measurements', async ({ request }) => {
        sent.push((await request.json()) as Record<string, any>);
        return HttpResponse.json({ code: 'DATE_IN_FUTURE', message: ERROR_MESSAGES.DATE_IN_FUTURE }, { status: 422 });
      }),
    );
    const { container } = await openForm();
    await measurePaint();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText(ERROR_MESSAGES.DATE_IN_FUTURE)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1]!.requestId).toBe(sent[0]!.requestId);
    expect(sent[0]).toMatchObject({ bookingId: BOOKING_ID, rows: [{ jobLineId: PAINT_LINE, place: 'Bedroom 2', nos: '1', length: '20', height: '10', deduction: false }] });
    expectEachMessageOnce(container);
  });

  it('submit asks for a photo first, and a saved draft opens its sheet', async () => {
    serveShell(server);
    const saved = sheet();
    server.use(
      http.post('/api/job-measurements', () => HttpResponse.json(saved, { status: 201 })),
      http.get('/api/job-measurements/:id', () => HttpResponse.json(saved)),
    );
    const { container } = await openForm();
    await measurePaint();
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText(/Take a photo of the work before submitting/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('heading', { name: 'Draft client measurement' })).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
