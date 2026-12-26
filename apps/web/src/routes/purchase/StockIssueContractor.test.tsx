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

const server = setupServer(), supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] }, itemId = newId(), date = todayIst();
const gupta = { id: newId(), name: 'Gupta Masonry' }, brickwork = newId();
const balance: StockBalance = { projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId, itemCode: 'CEM', itemName: 'Cement OPC 53', category: 'material', uom: 'bag', reorderLevel: null, qty: '100', receivedQty: '100', issuedQty: '0', lastMovement: date, low: false };
let posted: Array<Record<string, unknown>>;
let woQueries: string[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = []; woQueries = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/stock/balances', () => HttpResponse.json([balance])),
    http.get('/api/work-orders', ({ request }) => {
      woQueries.push(new URL(request.url).search);
      // Two open orders of the same contractor: named once in the list.
      return HttpResponse.json([
        { id: brickwork, docNo: 'WO/26-27/0001', title: 'Brickwork', contractorId: gupta.id, contractorName: gupta.name, projectId: PROJECT.id, status: 'posted', workStatus: 'open' },
        { id: newId(), docNo: 'WO/26-27/0002', title: 'Plaster', contractorId: gupta.id, contractorName: gupta.name, projectId: PROJECT.id, status: 'posted', workStatus: 'open' },
      ]);
    }),
    http.post('/api/stock/issues', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posted.push(body);
      return HttpResponse.json({ id: newId(), createdBy: supervisor.id, requestId: body.requestId, projectId: body.projectId, itemId: body.itemId, date: body.date, qty: '-' + body.qty, note: body.note, contractorId: body.contractorId ?? null, workOrderId: body.workOrderId ?? null }, { status: 201 });
    }),
  );
});

it('names the contractor given the material, from those with an open work order on the site', async () => {
  const { container } = renderApp('/stock');
  await userEvent.click(await screen.findByRole('button', { name: 'Issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  const picker = (await within(dialog).findByLabelText('Given to (contractor)')) as HTMLSelectElement;
  await waitFor(() => expect([...picker.options].map((o) => o.textContent)).toEqual(['Direct work (no contractor)', gupta.name]));
  expect(woQueries).toEqual([`?projectId=${PROJECT.id}&open=true`]);
  await userEvent.selectOptions(picker, gupta.id);
  // Pass 8, 3.1: two open orders, so the issue says which one.
  await userEvent.selectOptions(within(dialog).getByLabelText('For which work order?'), brickwork);
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '40');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Issue to work' })).toBeNull());
  expect(posted).toEqual([expect.objectContaining({ projectId: PROJECT.id, itemId, qty: '40', contractorId: gupta.id, workOrderId: brickwork })]);
  expectEachMessageOnce(container);
});

it('leaves the issue as direct work when no contractor is chosen', async () => {
  renderApp('/stock');
  await userEvent.click(await screen.findByRole('button', { name: 'Issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  await within(dialog).findByLabelText('Given to (contractor)');
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '10');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]!.contractorId ?? null).toBeNull();
});
