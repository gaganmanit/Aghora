import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { IndentForm } from './IndentForm';
import { indentKey, ITEMS_KEY, type IndentDetail, type Item } from './types';

const server = setupServer(), owner = user('owner'), id = newId();
const a = '2026-12-12T09:00:00.000Z', b = '2026-12-12T09:00:00.001Z', c = '2026-12-12T09:00:00.002Z';
const item: Item = { id: newId(), code: 'CEM', name: 'Example cement', category: 'material', uom: 'bag', hsnSac: null, gstBps: 1800, reorderLevel: null, active: true, createdAt: a };
const opened: IndentDetail = {
  id, docNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, requiredBy: '2026-12-16',
  note: null, status: 'draft', createdAt: a, updatedAt: a, createdBy: owner.id, createdByName: owner.name, createdByRole: 'owner',
  lines: [{ id: newId(), lineNo: 1, itemId: item.id, itemCode: item.code, itemName: item.name, uom: 'bag', qty: '5.000', note: null, orderedQty: '0.000' }],
  orders: [], history: [], orderStatus: 'none',
};
const newer = { ...opened, updatedAt: b, lines: [{ ...opened.lines[0]!, qty: '12.000', note: 'Only sealed bags' }] };
const writes: Array<{ revision: string | null; body: unknown }> = [];
const submits: Array<string | null> = [];
let current: IndentDetail, fail: boolean;
const failed = () => HttpResponse.json({ code: 'TEMPORARY', message: 'Refresh interrupted' }, { status: 503 });
const url = '/api/indents/' + id;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  writes.length = submits.length = 0;
  current = opened;
  fail = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/items', () => HttpResponse.json([item])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get(url, () => fail ? failed() : HttpResponse.json(current)),
    http.patch(url, async ({ request }) => {
      const revision = request.headers.get('if-match');
      writes.push({ revision, body: await request.json() });
      if (revision !== JSON.stringify(current.updatedAt)) {
        return HttpResponse.json({ code: 'INDENT_CHANGED', message: 'This indent changed' }, { status: 409 });
      }
      current = { ...current, updatedAt: c };
      return HttpResponse.json(current);
    }),
    http.post(url + '/submit', ({ request }) => {
      submits.push(request.headers.get('if-match'));
      return HttpResponse.json({ ...current, status: 'submitted', docNo: 'IND/0001' });
    }),
  );
});
const button = (name: string) => screen.getByRole('button', { name });
async function open() {
  const qc = testQueryClient(), saved = vi.fn();
  const form = (copy: IndentDetail) => <QueryClientProvider client={qc}><IndentForm indent={copy} onSaved={saved} /></QueryClientProvider>;
  const view = render(form(opened));
  await userEvent.type(await screen.findByLabelText('Note'), 'Keep dry');
  return { qc, saved, refresh: (copy: IndentDetail) => view.rerender(form(copy)) };
}
function preserved() {
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep dry');
  expect(screen.getByLabelText('Item 1 quantity')).toHaveProperty('value', '5');
}

it('guards duplicate clicks and submits only the revision acknowledged by the save', async () => {
  const { saved } = await open();
  const form = button('Submit').closest('form')!;
  act(() => { fireEvent.submit(form); fireEvent.submit(form); });
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(writes.map(w => w.revision)).toEqual([JSON.stringify(a)]);
  expect(submits).toEqual([JSON.stringify(c)]);
});

it('keeps the local note on refresh and combines it with reviewed quantities only by choice', async () => {
  const { refresh, saved } = await open();
  current = newer;
  refresh(current);
  preserved();
  expect(button('Save draft')).toHaveProperty('disabled', true);
  await userEvent.click(button('Review saved indent'));
  await screen.findByText(/Only sealed bags/);
  preserved();
  await userEvent.click(button('Use saved indent and keep my note'));
  expect(screen.getByLabelText('Item 1 quantity')).toHaveProperty('value', '12');
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep dry');
  expect(writes).toHaveLength(0);
  await userEvent.click(button('Save draft'));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(writes).toMatchObject([{ revision: JSON.stringify(b), body: { note: 'Keep dry', lines: [{ qty: '12', note: 'Only sealed bags' }] } }]);
});

it('blocks stale save and submit through failed review and a second unacknowledged change', async () => {
  await open();
  current = newer;
  await userEvent.click(button('Submit'));
  const review = await screen.findByRole('button', { name: 'Review saved indent' });
  fail = true;
  await userEvent.click(review);
  await screen.findByText('Refresh interrupted');
  preserved();
  expect(button('Submit')).toHaveProperty('disabled', true);
  expect(button('Save draft')).toHaveProperty('disabled', true);
  fail = false;
  await userEvent.click(review);
  await screen.findByText(/Only sealed bags/);
  current = { ...newer, updatedAt: c, note: 'Office correction' };
  await userEvent.click(button('Use saved indent and keep my note'));
  await userEvent.click(button('Submit'));
  await screen.findByRole('button', { name: 'Review saved indent' });
  expect(writes.map(w => w.revision)).toEqual([JSON.stringify(a), JSON.stringify(b)]);
  expect(submits).toHaveLength(0);
});

it.each(['submitted', 'wrong indent', 'wrong creator'])('never authorizes editing a %s readback', async kind => {
  await open();
  current = { ...newer, ...(kind === 'submitted' ? { status: 'submitted' as const } : kind === 'wrong indent' ? { id: newId() } : { createdBy: newId() }) };
  await userEvent.click(button('Save draft'));
  await userEvent.click(await screen.findByRole('button', { name: 'Review saved indent' }));
  await screen.findByText(kind === 'submitted' ? /already submitted/ : /unexpected answer/);
  preserved();
  expect(screen.queryByRole('button', { name: /Use saved indent/ })).toBeNull();
  expect(button('Submit')).toHaveProperty('disabled', true);
});

it('rechecks the operator before writing a draft', async () => {
  await open();
  server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))));
  await userEvent.click(button('Submit'));
  await screen.findByText(/indent was opened by a different login/);
  expectEachMessageOnce(document.body);
  preserved();
  expect(writes).toHaveLength(0);
  expect(submits).toHaveLength(0);
});

it('keeps entries and blocks writes during a failed item refresh', async () => {
  const { qc } = await open();
  server.use(http.get('/api/items', failed));
  await act(async () => { await qc.refetchQueries({ queryKey: ITEMS_KEY }); });
  await screen.findByText('Refresh interrupted');
  preserved();
  expect(button('Save draft')).toHaveProperty('disabled', true);
  server.use(http.get('/api/items', () => HttpResponse.json([item])));
  await userEvent.click(button('Check lists again'));
  await waitFor(() => expect(button('Submit')).toHaveProperty('disabled', false));
  preserved();
});

it('retains the mounted edit during a temporary detail refresh failure', async () => {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/indents/' + id] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit draft' }));
  await userEvent.type(await screen.findByLabelText('Note'), 'Keep dry');
  fail = true;
  await act(async () => { await qc.refetchQueries({ queryKey: indentKey(id) }); });
  const retry = await screen.findByRole('button', { name: 'Check indent again' });
  preserved();
  expect(button('Save draft')).toHaveProperty('disabled', true);
  fail = false;
  await userEvent.click(retry);
  await waitFor(() => expect(button('Save draft')).toHaveProperty('disabled', false));
  preserved();
});

it('never revives a denied indent from cache after a later network failure', async () => {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/indents/' + id] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  await screen.findByRole('button', { name: 'Edit draft' });
  server.use(http.get(url, () => HttpResponse.json({ code: 'FORBIDDEN', message: 'Site reassigned' }, { status: 403 })));
  await act(async () => { await qc.refetchQueries({ queryKey: indentKey(id) }); });
  await screen.findByText('Site reassigned');
  server.use(http.get(url, failed));
  await act(async () => { await qc.refetchQueries({ queryKey: indentKey(id) }); });
  expect(screen.queryByText('Example cement')).toBeNull();
  expect(qc.getQueryData(indentKey(id))).toBeUndefined();
});

async function prepareNew(onSaved: (d: IndentDetail) => void) {
  const view = render(<QueryClientProvider client={testQueryClient()}><IndentForm onSaved={onSaved} /></QueryClientProvider>);
  await userEvent.selectOptions(await screen.findByLabelText('Item 1'), item.id);
  await userEvent.type(screen.getByLabelText('Item 1 quantity'), '5');
  await userEvent.type(screen.getByLabelText('Note'), 'Sensitive site note');
  return view;
}

it('keeps the initiating actor on POST even if the account switches just after the access check', async () => {
  const saved = vi.fn();
  await prepareNew(saved);
  const other = user('manager');
  let body: Record<string, unknown> | undefined;
  server.use(
    http.get('/api/me', () => {
      setTokens({ accessToken: 'other', refreshToken: 'other' });
      return HttpResponse.json(owner);
    }),
    http.post('/api/indents', async ({ request }) => {
      expect(request.headers.get('authorization')).toBe('Bearer other');
      body = await request.json() as Record<string, unknown>;
      return body.expectedOperatorId !== other.id
        ? HttpResponse.json({ code: 'INDENT_OPERATOR_CHANGED', message: 'Account changed' }, { status: 409 })
        : HttpResponse.json({ ...opened, createdBy: other.id }, { status: 201 });
    }),
  );
  await userEvent.click(button('Submit'));
  await screen.findByText('Account changed');
  expect(body?.expectedOperatorId).toBe(owner.id);
  expect(body?.requestId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
  expect(saved).not.toHaveBeenCalled();
  expect(submits).toHaveLength(0);
});

it.each(['saved', 'missing', 'other owner'])('checks an interrupted new request across reload before any retry (%s)', async outcome => {
  const saved = vi.fn();
  const attempts: unknown[] = [];
  server.use(
    http.post('/api/indents', async ({ request }) => {
      const body = await request.json() as Record<string, unknown>;
      attempts.push(body);
      return attempts.length === 1 ? HttpResponse.error() : HttpResponse.json({ ...opened, requestId: body.requestId }, { status: 201 });
    }),
    http.get('/api/indents/requests/:requestId', ({ request, params }) => {
      expect(new URL(request.url).searchParams.get('expectedOperatorId')).toBe(owner.id);
      if (outcome === 'missing') return HttpResponse.json({ code: 'INDENT_REQUEST_NOT_FOUND', message: 'No request' }, { status: 404 });
      return HttpResponse.json({ ...newer, requestId: params.requestId, createdBy: outcome === 'saved' ? owner.id : newId() });
    }),
  );
  const first = await prepareNew(saved);
  await userEvent.click(button('Submit'));
  await screen.findByRole('button', { name: 'Check saved request' });
  first.unmount();
  render(<QueryClientProvider client={testQueryClient()}><IndentForm onSaved={saved} /></QueryClientProvider>);
  const check = await screen.findByRole('button', { name: 'Check saved request' });
  expect(screen.queryByDisplayValue('Sensitive site note')).toBeNull();
  expect(attempts).toHaveLength(1);
  await userEvent.click(check);
  if (outcome === 'missing') {
    await userEvent.click(await screen.findByRole('button', { name: 'Retry as draft' }));
    await waitFor(() => expect(attempts).toHaveLength(2));
    expect(attempts[1]).toEqual(attempts[0]);
  } else if (outcome === 'other owner') {
    await screen.findByText(/unexpected answer/);
    expect(screen.getAllByText(/before (making another request|you try again)/)).toHaveLength(1);
    expectEachMessageOnce(document.body);
    expect(saved).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Retry as draft' })).toBeNull();
    expect(attempts).toHaveLength(1);
  } else {
    await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id, updatedAt: b })));
    expect(attempts).toHaveLength(1);
  }
  expect(submits).toHaveLength(0);
  expect(writes).toHaveLength(0);
});
