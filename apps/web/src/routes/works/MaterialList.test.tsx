import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { serveBookingShell, worksBooking } from './billFixtures';

/** Pass 12, 3.6: the job's material list and its draft indent. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const tileItem = newId();
const tileRate = newId();
const tileNorm = newId();

function serve(role: 'owner' | 'manager' | 'accountant' = 'manager') {
  const b = worksBooking({ stage: 'booked', agreementDate: '2026-12-16' });
  serveBookingShell(server, b, role);
  const list = {
    bookingId: b.id, bookingNo: b.bookingNo, projectId: b.projectId,
    items: [{ itemId: tileItem, itemCode: 'TILE-VIT', itemName: 'Vitrified tiles 600 x 600', uom: 'sqft', qty: '66.000' }],
    lines: [
      { jobLineId: newId(), lineNo: 1, tradeRateId: tileRate, trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', openQty: '60.000', status: 'norms', statusText: 'From its norms',
        norms: [{ normId: tileNorm, name: 'Tiles per sq ft', itemId: tileItem, itemName: 'Vitrified tiles 600 x 600', uom: 'sqft', qtyPerUnit: '1.100', qty: '66.000', warning: null }] },
      { jobLineId: newId(), lineNo: 2, tradeRateId: newId(), trade: 'painting', description: 'Interior emulsion', unit: 'sqft', openQty: '500.000', status: 'no_norm', statusText: 'No norm', norms: [] },
      { jobLineId: newId(), lineNo: 3, tradeRateId: null, trade: 'demolition', description: 'Break the old platform', unit: 'nos', openQty: '1.000', status: 'typed', statusText: 'Typed line: no norm', norms: [] },
    ],
  };
  server.use(http.get(`/api/bookings/${b.id}/material-list`, () => HttpResponse.json(list)));
  return b;
}

it('lists the material by item, and each line with its norm or No norm', async () => {
  const b = serve();
  const { container } = renderApp(`/bookings/${b.id}/material-list`);
  const items = await screen.findByRole('list', { name: 'Material to order' });
  expect(within(items).getByText('Vitrified tiles 600 x 600')).toBeTruthy();
  expect(within(items).getByText('66 sqft')).toBeTruthy();
  const lines = screen.getByRole('list', { name: "The job's lines" });
  expect(within(lines).getByText('No norm')).toBeTruthy();
  expect(within(lines).getByText('Typed line: no norm')).toBeTruthy();
  // A typed line has no list line to give norms to.
  expect(within(lines).getAllByRole('button', { name: 'Norms for this list line' })).toHaveLength(2);
  expectEachMessageOnce(container);
});

it('Draft indent posts the list and opens the draft', async () => {
  const b = serve();
  let sent: Record<string, unknown> | null = null;
  const indentId = newId();
  server.use(
    http.post(`/api/bookings/${b.id}/material-list/indent`, async ({ request }) => {
      sent = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ id: indentId }, { status: 201 });
    }),
    http.get(`/api/indents/${indentId}`, () => HttpResponse.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 })),
  );
  renderApp(`/bookings/${b.id}/material-list`);
  await userEvent.click(await screen.findByRole('button', { name: 'Draft indent' }));
  await userEvent.click(screen.getByRole('button', { name: 'Make the draft' }));
  await waitFor(() => expect(sent).not.toBeNull());
  expect(sent).toMatchObject({ requiredBy: expect.any(String), requestId: expect.any(String) });
});

it('an empty list says why once', async () => {
  const b = serve();
  server.use(
    http.post(`/api/bookings/${b.id}/material-list/indent`, () => HttpResponse.json({ code: 'MATERIAL_LIST_EMPTY', message: ERROR_MESSAGES.MATERIAL_LIST_EMPTY }, { status: 422 })),
  );
  const { container } = renderApp(`/bookings/${b.id}/material-list`);
  await userEvent.click(await screen.findByRole('button', { name: 'Draft indent' }));
  await userEvent.click(screen.getByRole('button', { name: 'Make the draft' }));
  expect(await screen.findByText(ERROR_MESSAGES.MATERIAL_LIST_EMPTY)).toBeTruthy();
  expectEachMessageOnce(container);
});

it('a job whose normed lines are all measured says nothing is left to order', async () => {
  const b = worksBooking({ stage: 'booked', agreementDate: '2026-12-16' });
  serveBookingShell(server, b, 'manager');
  server.use(
    http.get(`/api/bookings/${b.id}/material-list`, () =>
      HttpResponse.json({
        bookingId: b.id, bookingNo: b.bookingNo, projectId: b.projectId, items: [],
        lines: [{ jobLineId: newId(), lineNo: 1, tradeRateId: tileRate, trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', openQty: '0.000', status: 'norms', statusText: 'From its norms',
          norms: [{ normId: tileNorm, name: 'Tiles per sq ft', itemId: tileItem, itemName: 'Vitrified tiles 600 x 600', uom: 'sqft', qtyPerUnit: '1.100', qty: '0.000', warning: null }] }],
      }),
    ),
  );
  renderApp(`/bookings/${b.id}/material-list`);
  expect(await screen.findByText('The lines with norms are all measured, so nothing is left to order.')).toBeTruthy();
  expect(screen.queryByText(/No line has a norm yet/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Draft indent' })).toBeNull();
});

it('the accountant sees the list but drafts no indent and sets no norms', async () => {
  const b = serve('accountant');
  renderApp(`/bookings/${b.id}/material-list`);
  await screen.findByRole('list', { name: 'Material to order' });
  expect(screen.queryByRole('button', { name: 'Draft indent' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Norms for this list line' })).toBeNull();
});
