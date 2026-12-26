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

/** Pass 13, 1.3: the stock page shows each site's reorder level, and the office sets it per site. */
const server = setupServer(), itemId = newId();
let balance: StockBalance;
let saved: unknown[];
let removed: number;

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  balance = { projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId, itemCode: 'CEM', itemName: 'Cement OPC 53', category: 'material', uom: 'bag', reorderLevel: '50.000', siteLevel: false, qty: '40', receivedQty: '40', issuedQty: '0', lastMovement: todayIst(), low: true, valuePaise: 1_600_000, avgCostPaise: 40_000 };
  saved = [];
  removed = 0;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/stock/balances', () => HttpResponse.json([balance])),
    http.get('/api/stock/low', () => HttpResponse.json({ rows: [] })),
    http.get('/api/stock/movements', () => HttpResponse.json([])),
    http.put(`/api/projects/${PROJECT.id}/stock-levels/${itemId}`, async ({ request }) => {
      const body = (await request.json()) as { reorderLevel: string; reorderQty: string | null };
      saved.push(body);
      balance = { ...balance, reorderLevel: Number(body.reorderLevel).toFixed(3), siteLevel: true, low: Number(balance.qty) <= Number(body.reorderLevel) };
      return HttpResponse.json({ itemId, projectId: PROJECT.id, reorderLevel: Number(body.reorderLevel).toFixed(3), reorderQty: null });
    }),
    http.delete(`/api/projects/${PROJECT.id}/stock-levels/${itemId}`, () => {
      removed++;
      balance = { ...balance, reorderLevel: '50.000', siteLevel: false, low: true };
      return HttpResponse.json({ removed: true });
    }),
  );
});

it("sets this site's level, shows it as the site's, and goes back to the item's", async () => {
  const { container } = renderApp('/stock');
  const table = await screen.findByRole('table', { name: 'Site stock' });
  const row = (await within(table).findByText('Cement OPC 53')).closest('tr')!;
  expect(row.textContent).toContain('Item');
  await userEvent.click(row);
  const drawer = await screen.findByRole('dialog');
  const editor = within(drawer).getByRole('region', { name: `Reorder level at ${PROJECT.code}` });
  expect(editor.textContent).toContain("the item's level");
  // Empty level is refused on the phone, said once.
  await userEvent.click(within(editor).getByRole('button', { name: 'Save for this site' }));
  expect(within(editor).getByText('Enter the level')).toBeTruthy();
  expectEachMessageOnce(container);
  await userEvent.type(within(editor).getByLabelText(/^Level/), '30');
  await userEvent.click(within(editor).getByRole('button', { name: 'Save for this site' }));
  await waitFor(() => expect(saved).toEqual([{ reorderLevel: '30', reorderQty: null }]));
  expect(await within(editor).findByText(/this site\)/)).toBeTruthy();
  await userEvent.click(within(editor).getByRole('button', { name: "Use the item's level" }));
  await waitFor(() => expect(removed).toBe(1));
  expect(await within(editor).findByText(/the item's level\)/)).toBeTruthy();
  expectEachMessageOnce(container);
});

it('a supervisor sees the level but cannot set it', async () => {
  server.use(http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })));
  balance = { ...balance, valuePaise: undefined, avgCostPaise: undefined };
  renderApp('/stock');
  const table = await screen.findByRole('table', { name: 'Site stock' });
  await userEvent.click((await within(table).findByText('Cement OPC 53')).closest('tr')!);
  const drawer = await screen.findByRole('dialog');
  expect(within(drawer).queryByRole('region', { name: `Reorder level at ${PROJECT.code}` })).toBeNull();
});
