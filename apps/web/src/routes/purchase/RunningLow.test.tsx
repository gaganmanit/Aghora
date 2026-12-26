import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import type { StockBalance } from './types';

/** Pass 8, 3.2: Running low on the stock page, with Raise indent for the site and item. */
const server = setupServer(), supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] }, itemId = newId();
const balance: StockBalance = { projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId, itemCode: 'CEM', itemName: 'Cement OPC 53', category: 'material', uom: 'bag', reorderLevel: '50.000', qty: '30', receivedQty: '30', issuedQty: '0', lastMovement: todayIst(), low: true };
let lowRows: unknown[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  lowRows = [{ projectId: PROJECT.id, projectCode: PROJECT.code, itemId, itemName: 'Cement OPC 53', uom: 'bag', reorderLevel: '50.000', balance: '30.000', onOrder: '10.000', short: '10.000' }];
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/stock/balances', () => HttpResponse.json([balance])),
    http.get('/api/stock/low', () => HttpResponse.json({ rows: lowRows })),
  );
});

it('lists what is running low and raises an indent for that site and item', async () => {
  const { container } = renderApp('/stock');
  const section = await screen.findByRole('region', { name: 'Running low' });
  const row = await within(section).findByText('Cement OPC 53');
  const li = row.closest('li')!;
  expect(li.textContent).toContain('30 bag at site');
  expect(li.textContent).toContain('10 bag on order');
  expect(li.textContent).toContain('10 bag short of 50');
  const raise = within(li).getByRole('link', { name: 'Raise indent' });
  expect(raise.getAttribute('href')).toBe(`/indents/new?projectId=${PROJECT.id}&itemId=${itemId}`);
  expect(container.textContent).not.toContain('₹');
  expectEachMessageOnce(container);
});

it('says nothing when no item is running low', async () => {
  lowRows = [];
  renderApp('/stock');
  await screen.findByRole('table', { name: 'Site stock' }).catch(() => screen.findAllByText('Cement OPC 53'));
  expect(screen.queryByRole('region', { name: 'Running low' })).toBeNull();
});
