import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import type { StockBalance } from './types';

/** Pass 12, 3.7: the trade of a stock issue on a works site, at 390 px. Fictional names. */
const server = setupServer(), supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] }, date = todayIst();
const putty = newId(), tiles = newId();
const bal = (itemId: string, itemName: string, uom: string): StockBalance => ({ projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId, itemCode: itemName.slice(0, 4).toUpperCase(), itemName, category: 'material', uom, reorderLevel: null, qty: '100', receivedQty: '100', issuedQty: '0', lastMovement: date, low: false });
const TRADES = [{ trade: 'flooring_tiling', label: 'Flooring and tiling' }, { trade: 'painting', label: 'Painting' }];
let posted: Array<Record<string, unknown>>;

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  posted = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/stock/balances', () => HttpResponse.json([bal(putty, 'Wall putty', 'kg'), bal(tiles, 'Floor tiles', 'box')])),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/stock/low', () => HttpResponse.json({ rows: [] })),
    http.get('/api/work-orders', () => HttpResponse.json([])),
    http.get('/api/stock/issue-trades', ({ request }) => {
      const itemId = new URL(request.url).searchParams.get('itemId');
      return HttpResponse.json({ trades: TRADES, suggested: itemId === putty ? 'painting' : null });
    }),
    http.post('/api/stock/issues', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posted.push(body);
      return HttpResponse.json({ id: newId(), createdBy: supervisor.id, requestId: body.requestId, projectId: body.projectId, itemId: body.itemId, date: body.date, qty: '-' + body.qty, note: body.note, contractorId: null, workOrderId: null, trade: body.trade ?? null }, { status: 201 });
    }),
  );
});

it("the trade is pre-picked from the item's norm", async () => {
  const { container } = renderApp('/stock');
  await userEvent.click((await screen.findAllByRole('button', { name: 'Issue' }))[0]!);
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  await userEvent.selectOptions(within(dialog).getByLabelText('Item'), putty);
  const trade = (await within(dialog).findByLabelText('For which trade?')) as HTMLSelectElement;
  await waitFor(() => expect(trade.value).toBe('painting'));
  expect([...trade.options].map((o) => o.textContent)).toEqual(['Not assigned', 'Flooring and tiling', 'Painting']);
  expect(within(dialog).getByText("Picked from the item's norms. Change it if the material is for other work.")).toBeTruthy();
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '12');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toMatchObject({ itemId: putty, qty: '12', trade: 'painting' });
  expectEachMessageOnce(container);
});

it('Not assigned sends no trade', async () => {
  renderApp('/stock');
  await userEvent.click((await screen.findAllByRole('button', { name: 'Issue' }))[0]!);
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  await userEvent.selectOptions(within(dialog).getByLabelText('Item'), tiles);
  const trade = (await within(dialog).findByLabelText('For which trade?')) as HTMLSelectElement;
  expect(trade.value).toBe('');
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '2');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]!.trade).toBeUndefined();
});
