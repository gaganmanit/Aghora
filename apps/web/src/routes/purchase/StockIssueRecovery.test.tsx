import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, user } from '../../test-fixtures';
import { todayIst } from '../../workflow';
import type { StockBalance } from './types';
import { expectEachMessageOnceOnPage } from '../../test-utils';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());

const server = setupServer(), owner = user('owner'), itemId = newId(), date = todayIst();
const storageKey = 'aghora.stock-issue.v1.' + owner.id;
type Issue = { projectId: string; itemId: string; date: string; qty: string; note: string | null; requestId: string; expectedOperatorId: string };
type Movement = { id: string; createdBy: string; requestId: string; projectId: string; itemId: string; date: string; qty: string; note: string | null };
const initial: StockBalance = { projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId, itemCode: 'FIC-CEMENT', itemName: 'Fictional cement', category: 'material', uom: 'bag', reorderLevel: null, qty: '10', receivedQty: '10', issuedQty: '0', lastMovement: date, valuePaise: 100000, avgCostPaise: 10000, low: false };
let actor: typeof owner, projects: typeof PROJECT[], balances: StockBalance[], requests: Issue[], lookups: string[], records: Map<string, Movement>;
let mode: 'committed' | 'not-sent' | 'reject', forged: boolean, failBalances: boolean;
let view: ReturnType<typeof render>;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); focusManager.setFocused(undefined); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  actor = owner; projects = [PROJECT]; balances = [initial]; requests = []; lookups = []; records = new Map(); mode = 'committed'; forged = false; failBalances = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)), http.get('/api/projects', () => HttpResponse.json(projects)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])), http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/work-orders', () => HttpResponse.json([])),
    http.get('/api/stock/balances', () => failBalances ? HttpResponse.json({ code: 'OFFLINE', message: 'Stock check interrupted' }, { status: 503 }) : HttpResponse.json(balances)),
    http.post('/api/stock/issues', async ({ request }) => {
      const body = await request.json() as Issue; requests.push(body);
      if (mode === 'reject') return HttpResponse.json({ code: 'INSUFFICIENT_STOCK', message: 'Only 4 bags remain' }, { status: 422 });
      const key = body.requestId ?? 'missing-key';
      if (!records.has(key) && (mode === 'committed' || requests.length > 1)) records.set(key, { id: newId(), createdBy: actor.id, requestId: body.requestId, projectId: body.projectId, itemId: body.itemId, date: body.date, qty: '-' + body.qty, note: body.note });
      if (requests.length === 1) return HttpResponse.json({ code: 'OFFLINE', message: 'Connection interrupted' }, { status: 503 });
      return HttpResponse.json(records.get(key), { status: 201 });
    }),
    http.get('/api/stock/issues/requests/:id', ({ request, params }) => {
      const url = new URL(request.url); lookups.push(url.search);
      if (url.searchParams.get('expectedOperatorId') !== actor.id) return HttpResponse.json({ code: 'STOCK_ISSUE_OPERATOR_CHANGED', message: 'The operator changed' }, { status: 409 });
      if (!projects.some(p => p.id === url.searchParams.get('projectId'))) return HttpResponse.json({ code: 'FORBIDDEN', message: 'The original site is unavailable' }, { status: 403 });
      const row = records.get(String(params.id));
      if (!row) return HttpResponse.json({ code: 'STOCK_ISSUE_NOT_FOUND', message: 'No saved issue found' }, { status: 404 });
      return HttpResponse.json(forged ? { ...row, qty: '-9' } : row);
    }),
  );
});
function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })) {
  const router = makeRouter(client, createMemoryHistory({ initialEntries: ['/stock'] }));
  view = render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return client;
}
async function issue() {
  await userEvent.click(await screen.findByRole('button', { name: 'Issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '10');
  await userEvent.type(within(dialog).getByLabelText('Used for (optional)'), 'Keep this physical issue');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await waitFor(() => expect(requests).toHaveLength(1));
  await waitFor(() => {
    const action = within(dialog).queryByRole('button', { name: 'Check saved issue' }) ?? within(dialog).getByRole('button', { name: 'Issue' });
    expect(action).toHaveProperty('disabled', false);
  });
  return dialog;
}

async function confirmedUi() {
  await waitFor(() => {
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Issue to work' })).toBeNull();
  });
}

it('checks a committed lost response, freezes the request and confirms it without a second POST', async () => {
  mount(); const dialog = await issue();
  await within(dialog).findByText('Unconfirmed stock issue');
  expect(requests[0]!.requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(requests[0]!.expectedOperatorId).toBe(owner.id);
  expect(within(dialog).getByLabelText(/^Quantity used/)).toHaveProperty('disabled', true);
  expect(within(dialog).getByLabelText('Used for (optional)')).toHaveProperty('disabled', true);
  expect(within(dialog).queryByRole('button', { name: 'Retry this issue' })).toBeNull();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check saved issue' }));
  await confirmedUi();
  expect(requests).toHaveLength(1); expect(records.size).toBe(1);
  expect(lookups).toEqual(['?projectId=' + PROJECT.id + '&expectedOperatorId=' + owner.id]);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});

it('retries only the same frozen request after lookup confirms no saved issue, without automatic submission', async () => {
  mode = 'not-sent'; mount(); const dialog = await issue();
  await within(dialog).findByText('Unconfirmed stock issue');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check saved issue' }));
  const retry = await within(dialog).findByRole('button', { name: 'Retry this issue' });
  expect(requests).toHaveLength(1);
  expect(within(dialog).getByLabelText(/^Quantity used/)).toHaveProperty('value', '10');
  await userEvent.click(retry);
  await confirmedUi();
  expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]); expect(records.size).toBe(1);
});

it('restores a lost issue after same-tab remount with exhausted stock and never reposts it', async () => {
  const client = mount(); const firstDialog = await issue(); await within(firstDialog).findByText('Unconfirmed stock issue');
  view.unmount(); balances = [];
  mount(client);
  await userEvent.click(await screen.findByRole('button', { name: 'Review saved issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  expect(within(dialog).queryByDisplayValue('Keep this physical issue')).toBeNull();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check saved issue' }));
  await confirmedUi();
  expect(requests).toHaveLength(1); expect(records.size).toBe(1); expect(sessionStorage.getItem(storageKey)).toBeNull();
});

it('keeps the old operator’s request private after a session switch and sends no lookup or retry', async () => {
  const client = mount(); const dialog = await issue(); await within(dialog).findByText('Unconfirmed stock issue');
  actor = user('owner');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check saved issue' }));
  await within(dialog).findByText(/different login|site access or role changed/i);
  expect(within(dialog).queryByDisplayValue('Keep this physical issue')).toBeNull();
  expect(lookups).toEqual([]); expect(requests).toHaveLength(1);
  await act(async () => { client.setQueryData(['me'], actor); });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Issue to work' })).toBeNull());
  expect(screen.queryByRole('button', { name: 'Review saved issue' })).toBeNull();
  expect(sessionStorage.getItem(storageKey)).toContain('Keep this physical issue');
});

it('hides the frozen site details after assignment loss and keeps the request private', async () => {
  const client = mount(); const dialog = await issue(); await within(dialog).findByText('Unconfirmed stock issue');
  projects = []; balances = [];
  await act(async () => { await client.invalidateQueries({ queryKey: ['stock'] }); });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check saved issue' }));
  await within(dialog).findByText(/no longer have access to the site/i);
  expect(within(dialog).queryByDisplayValue('Keep this physical issue')).toBeNull();
  expect(lookups).toEqual([]); expect(requests).toHaveLength(1);
  expect(sessionStorage.getItem(storageKey)).toContain('Keep this physical issue');
});

it('keeps an inconsistent lookup response unconfirmed and never clears or resends the intention', async () => {
  mount(); const dialog = await issue(); await within(dialog).findByText('Unconfirmed stock issue');
  forged = true;
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check saved issue' }));
  await within(dialog).findByText(/unexpected answer/i);
  expect(requests).toHaveLength(1); expect(sessionStorage.getItem(storageKey)).not.toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Retry this issue' })).toBeNull();
});

it('does not send a stock issue if its recovery intention cannot be stored', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '10');
  const original = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) { if (key.startsWith('aghora.stock-issue.v1.')) throw Error('Unavailable'); return original.call(this, key, value); });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await within(dialog).findByText(/could not keep.*request.*recovery/i);
  expect(requests).toEqual([]);
  expect(within(dialog).getByLabelText(/^Quantity used/)).toHaveProperty('value', '10');
});


it('guards synchronous submit events before a delayed second operator check can create another intention', async () => {
  let meReads = 0;
  let releaseSecond = () => {};
  const secondCheck = new Promise<void>(resolve => { releaseSecond = resolve; });
  server.use(
    http.get('/api/me', async () => { meReads++; if (meReads > 2) await secondCheck; return HttpResponse.json(actor); }),
    http.post('/api/stock/issues', async ({ request }) => {
      const body = await request.json() as Issue; requests.push(body);
      const row = { id: newId(), createdBy: actor.id, requestId: body.requestId, projectId: body.projectId, itemId: body.itemId, date: body.date, qty: '-' + body.qty, note: body.note };
      records.set(body.requestId, row); return HttpResponse.json(row, { status: 201 });
    }),
  );
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '10');
  const form = dialog.querySelector('form')!;
  try {
    await act(async () => { fireEvent.submit(form); fireEvent.submit(form); });
    await waitFor(() => expect(requests).toHaveLength(1));
    await confirmedUi();
  } finally { releaseSecond(); }
  await act(async () => { await Promise.resolve(); });
  expect(meReads).toBe(2); expect(requests).toHaveLength(1); expect(records.size).toBe(1);
});

it('does not clear an unconfirmed request when the operator check rejects a retry with 422', async () => {
  mode = 'not-sent'; mount(); const dialog = await issue(); await within(dialog).findByText('Unconfirmed stock issue');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check saved issue' }));
  const retry = await within(dialog).findByRole('button', { name: 'Retry this issue' });
  server.use(http.get('/api/me', () => HttpResponse.json({ code: 'CHECK_FAILED', message: 'Operator check interrupted' }, { status: 422 })));
  await userEvent.click(retry);
  await within(dialog).findByText('Operator check interrupted');
  expect(requests).toHaveLength(1); expect(sessionStorage.getItem(storageKey)).toContain('Keep this physical issue');
  const quantity = within(dialog).queryByLabelText(/^Quantity used/);
  if (quantity) expect(quantity).toHaveProperty('disabled', true);
  expect(within(dialog).getByText('Unconfirmed stock issue')).toBeTruthy();
});

it('allows a corrected quantity with a new intention after the server definitively declines creation', async () => {
  mode = 'reject'; mount(); const dialog = await issue();
  await within(dialog).findByText('Only 4 bags remain');
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  const quantity = within(dialog).getByLabelText(/^Quantity used/);
  expect(quantity).toHaveProperty('disabled', false);
  expect(within(dialog).getByLabelText('Used for (optional)')).toHaveProperty('value', 'Keep this physical issue');
  await userEvent.clear(quantity); await userEvent.type(quantity, '4'); mode = 'not-sent';
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await confirmedUi();
  expect(requests).toHaveLength(2); expect(requests[1]!.qty).toBe('4');
  expect(requests[1]!.requestId).not.toBe(requests[0]!.requestId); expect(records.size).toBe(1);
});


it.each(['site assignment', 'stock read'])('repairs a stale %s in the same dialog before retrying the checked request', async source => {
  mode = 'not-sent'; const client = mount(); const dialog = await issue(); await within(dialog).findByText('Unconfirmed stock issue');
  if (source === 'site assignment') { projects = []; balances = []; } else failBalances = true;
  await act(async () => { await client.invalidateQueries({ queryKey: ['stock'] }); });
  await waitFor(() => expect(within(dialog).queryByDisplayValue('Keep this physical issue')).toBeNull());
  projects = [PROJECT]; balances = [initial]; failBalances = false;
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check saved issue' }));
  const retry = await within(dialog).findByRole('button', { name: 'Retry this issue' });
  await waitFor(() => expect(retry).toHaveProperty('disabled', false));
  expect(within(dialog).getByLabelText('Used for (optional)')).toHaveProperty('value', 'Keep this physical issue');
  await userEvent.click(retry);
  await confirmedUi();
  expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]); expect(records.size).toBe(1);
});

it('updates the open movement drawer on focus, hides failed history and closes it when stock is omitted', async () => {
  let history = 'Earlier delivery'; let historyReads = 0; let failHistory = false;
  server.use(http.get('/api/stock/movements', () => {
    historyReads++;
    return failHistory ? HttpResponse.json({ code: 'OFFLINE', message: 'History unavailable' }, { status: 503 }) : HttpResponse.json([
      { id: newId(), date, type: 'GRN_IN', projectId: PROJECT.id, projectCode: PROJECT.code, itemId, itemName: initial.itemName, uom: 'bag', qty: '10', sourceNo: null, sourceId: null, note: history, createdByName: 'Fictional storekeeper' },
    ]);
  }));
  mount();
  const table = await screen.findByRole('table', { name: 'Site stock' });
  await userEvent.click(await within(table).findByText(initial.itemName));
  const drawer = await screen.findByRole('dialog', { name: initial.itemName });
  await within(drawer).findByText('Earlier delivery');
  balances = [{ ...initial, qty: '2', valuePaise: 20000 }]; history = 'Latest issue';
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await within(drawer).findByText('Latest issue');
  await waitFor(() => expect(within(drawer).getByText(/2 bag on hand/)).toBeTruthy());
  expect(historyReads).toBe(2);
  failHistory = true;
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await within(drawer).findByText('History unavailable');
  expect(within(drawer).queryByText('Latest issue')).toBeNull();
  expect(within(drawer).getByRole('button', { name: 'Retry history' })).toBeTruthy();
  balances = [];
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: initial.itemName })).toBeNull());
});

it('keeps the first offline intention through remount even when its operator check prevented every POST', async () => {
  const client = mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Issue' }));
  const dialog = await screen.findByRole('dialog', { name: 'Issue to work' });
  await userEvent.type(within(dialog).getByLabelText(/^Quantity used/), '10');
  await userEvent.type(within(dialog).getByLabelText('Used for (optional)'), 'Offline physical issue');
  server.use(http.get('/api/me', () => HttpResponse.error()));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
  await within(dialog).findByRole('alert');
  expect(requests).toEqual([]);
  expect(sessionStorage.getItem(storageKey)).toContain('Offline physical issue');
  view.unmount(); mount(client);
  await userEvent.click(await screen.findByRole('button', { name: 'Review saved issue' }));
  const restored = await screen.findByRole('dialog', { name: 'Issue to work' });
  expect(within(restored).queryByDisplayValue('Offline physical issue')).toBeNull();
  server.use(http.get('/api/me', () => HttpResponse.json(owner)));
  await userEvent.click(within(restored).getByRole('button', { name: 'Check saved issue' }));
  const retry = await within(restored).findByRole('button', { name: 'Retry this issue' });
  await waitFor(() => expect(retry).toHaveProperty('disabled', false));
  expect(within(restored).getByLabelText('Used for (optional)')).toHaveProperty('value', 'Offline physical issue');
  expect(within(restored).getByLabelText(/^Quantity used/)).toHaveProperty('value', '10');
  expect(requests).toEqual([]);
});
