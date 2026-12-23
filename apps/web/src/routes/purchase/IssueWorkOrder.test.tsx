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

/** Pass 8, 3.1: "For which work order?" appears only when the contractor has more than one open order. */
const server = setupServer(), supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] }, itemId = newId(), date = todayIst();
const gupta = { id: newId(), name: 'Gupta Masonry' }, yadav = { id: newId(), name: 'Yadav Plaster' };
const brick = { id: newId(), docNo: 'WO/26-27/0001', title: 'Brickwork' }, plaster = { id: newId(), docNo: 'WO/26-27/0002', title: 'Plaster' };
const yadavWo = { id: newId(), docNo: 'WO/26-27/0003', title: 'Flooring' };
const balance: StockBalance = { projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId, itemCode: 'CEM', itemName: 'Cement OPC 53', category: 'material', uom: 'bag', reorderLevel: null, qty: '100', receivedQty: '100', issuedQty: '0', lastMovement: date, low: false };
let posted: Array<Record<string, unknown>>;

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = [];
  const order = (wo: typeof brick, c: typeof gupta) => ({ ...wo, contractorId: c.id, contractorName: c.name, projectId: PROJECT.id, status: 'posted', workStatus: 'open' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/stock/balances', () => HttpResponse.json([balance])),
    http.get('/api/stock/low', () => HttpResponse.json({ rows: [] })),
    http.get('/api/work-orders', () => HttpResponse.json([order(brick, gupta), order(plaster, gupta), order(yadavWo, yadav)])),
    http.post('/api/stock/issues', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posted.push(body);
      return HttpResponse.json({ id: newId(), createdBy: supervisor.id, requestId: body.requestId, projectId: body.projectId, itemId: body.itemId, date: body.date, qty: '-' + body.qty, note: body.note, contractorId: body.contractorId ?? null, workOrderId: body.workOrderId ?? yadavWo.id }, { status: 201 });
    }),
  );
});

async function openIssue() {
  const view = renderApp('/stock');
  await userEvent.click(await screen.findByRole('button', { name: 'Issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  const picker = (await within(dialog).findByLabelText('Given to (contractor)')) as HTMLSelectElement;
  await waitFor(() => expect(picker.options).toHaveLength(3));
  return { ...view, dialog, picker };
}

it('order picker appears only for two orders', async () => {
  const { container, dialog, picker } = await openIssue();
  expect(within(dialog).queryByLabelText('For which work order?')).toBeNull();
  // One open order: nothing to choose, the server fills it in.
  await userEvent.selectOptions(picker, yadav.id);
  expect(within(dialog).queryByLabelText('For which work order?')).toBeNull();
  // Two open orders: the supervisor must say which.
  await userEvent.selectOptions(picker, gupta.id);
  const orders = (await within(dialog).findByLabelText('For which work order?')) as HTMLSelectElement;
  expect([...orders.options].map((o) => o.textContent)).toEqual(['Choose the work order', 'WO/26-27/0001 Brickwork', 'WO/26-27/0002 Plaster']);
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '40');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  expect(await within(dialog).findByText('Choose the work order this material is for.')).toBeTruthy();
  expect(posted).toEqual([]);
  await userEvent.selectOptions(orders, plaster.id);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Issue to work' })).toBeNull());
  expect(posted).toEqual([expect.objectContaining({ contractorId: gupta.id, workOrderId: plaster.id, qty: '40' })]);
  expectEachMessageOnce(container);
});

it('one order: the issue names the contractor only', async () => {
  const { dialog, picker } = await openIssue();
  await userEvent.selectOptions(picker, yadav.id);
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '5');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toMatchObject({ contractorId: yadav.id });
  expect(posted[0]!.workOrderId).toBeUndefined();
});
