import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { todayIst } from '../../workflow';
import { TransferForm } from './TransferForm';
import type { TransferDetail } from './types';
import { expectEachMessageOnceOnPage } from '../../test-utils';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());
vi.mock('@tanstack/react-router', async original => ({ ...await original<typeof import('@tanstack/react-router')>(), useNavigate: () => vi.fn(), Link: ({ to, children, ...props }: { to: string; children: import('react').ReactNode }) => <a href={to} {...props}>{children}</a> }));
const server = setupServer(), owner = user('owner'), a = { ...PROJECT, id: newId(), code: 'TR-A', name: 'Fictional sending site' }, b = { ...PROJECT, id: newId(), code: 'TR-B', name: 'Fictional receiving site' }, itemId = newId();
const stamp = '2026-12-13T01:00:00.000Z';
type Saved = TransferDetail & { requestId: string; updatedAt: string };
let actor = owner, saved: Saved | null, creates: Array<Record<string, unknown>>, submits: Array<Record<string, unknown>>, lookups: URL[], stockQty: string, stockStatus: number;
let createMode: 'ok' | 'before' | 'after' | 'reject', submitMode: 'ok' | 'before' | 'after';
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 'transfer-original', refreshToken: 'transfer-refresh' });
  actor = owner; saved = null; creates = []; submits = []; lookups = []; stockQty = '10.000'; stockStatus = 200; createMode = 'ok'; submitMode = 'ok';
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)),
    http.get('/api/projects', () => HttpResponse.json(actor.role === 'supervisor' ? [a, b].filter(p => actor.projectIds.includes(p.id)) : [a, b])),
    http.get('/api/site/sites', () => HttpResponse.json([a, b])),
    http.get('/api/stock/balances', () => stockStatus === 200 ? HttpResponse.json([{ projectId: a.id, projectCode: a.code, projectName: a.name, itemId, itemCode: 'TR-CEM', itemName: 'Fictional transfer cement', category: 'material', uom: 'bag', qty: stockQty, valuePaise: 100000, unitCostPaise: 10000, receivedQty: stockQty, issuedQty: '0.000' }]) : HttpResponse.json({ code: 'UNAVAILABLE', message: 'Transfer stock read interrupted' }, { status: stockStatus })),
    http.post('/api/stock-transfers', async ({ request }) => {
      const body = await request.json() as Record<string, unknown>; creates.push(body);
      if (createMode === 'reject') return HttpResponse.json({ code: 'BAD_DATE', message: 'Review the transfer date' }, { status: 422 });
      if (createMode === 'before' && creates.length === 1) return HttpResponse.error();
      if (!saved) saved = record(body);
      if (createMode === 'after' && creates.length === 1) return HttpResponse.error();
      return HttpResponse.json(saved, { status: 201 });
    }),
    http.get('/api/stock-transfers/requests/:requestId', ({ request, params }) => {
      const url = new URL(request.url); lookups.push(url);
      expect(url.searchParams.get('expectedOperatorId')).toBe(owner.id);
      return saved && saved.requestId === params.requestId ? HttpResponse.json(saved) : HttpResponse.json({ code: 'TRANSFER_REQUEST_NOT_FOUND', message: 'No visible transfer for this reference' }, { status: 404 });
    }),
    http.get('/api/stock-transfers/:id', ({ params }) => saved?.id === params.id ? HttpResponse.json(saved) : HttpResponse.json({ code: 'DOC_NOT_FOUND', message: 'Transfer unavailable' }, { status: 404 })),
    http.post('/api/stock-transfers/:id/submit', async ({ request, params }) => {
      const body = await request.json() as Record<string, unknown>; submits.push(body); expect(params.id).toBe(saved?.id);
      if (submitMode === 'before' && submits.length === 1) return HttpResponse.error();
      saved = { ...saved!, status: 'submitted', updatedAt: '2026-12-13T01:00:01.000Z' };
      if (submitMode === 'after' && submits.length === 1) return HttpResponse.error();
      return HttpResponse.json(saved);
    }),
  );
});
function record(body: Record<string, unknown>): Saved {
  return { id: newId(), requestId: String(body.requestId), docNo: null, fromProjectId: a.id, fromProjectCode: a.code, fromProjectName: a.name,
    toProjectId: b.id, toProjectCode: b.code, toProjectName: b.name, transferDate: String(body.transferDate), vehicleNo: body.vehicleNo as string | null, note: body.note as string | null,
    status: 'draft', createdBy: owner.id, createdByName: owner.name, createdByRole: owner.role, createdAt: stamp, updatedAt: stamp, journalEntryId: null, attachments: [], history: [],
    lines: (body.lines as Array<{ itemId: string; qty: string }>).map((l, i) => ({ ...l, lineNo: i + 1, itemCode: 'TR-CEM', itemName: 'Fictional transfer cement', uom: 'bag', qty: Number(l.qty).toFixed(3), onHandQty: stockQty, short: false })) };
}
function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })) {
  const onDone = vi.fn(); client.setQueryData(['me'], actor);
  const view = render(<QueryClientProvider client={client}><TransferForm onDone={onDone} /></QueryClientProvider>);
  return { ...view, client, onDone };
}
async function fill() {
  await within(screen.getByRole('combobox', { name: 'From site' })).findByRole('option', { name: /TR-A/ });
  await within(screen.getByRole('combobox', { name: 'To site' })).findByRole('option', { name: /TR-B/ });
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'From site' }), a.id);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'To site' }), b.id);
  await screen.findByRole('option', { name: /Fictional transfer cement/ });
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Item 1' }), itemId);
  await userEvent.type(screen.getByRole('textbox', { name: /Quantity/ }), '4.5');
  await userEvent.type(screen.getByLabelText('Vehicle no. (optional)'), 'mp04 ab1234');
  await userEvent.type(screen.getByLabelText('Note'), 'Keep this fictional transfer intention');
}
async function send() { const view = mount(); await fill(); await userEvent.click(screen.getByRole('button', { name: 'Send for approval' })); await settled(); return view; }
const settled = () => waitFor(() => expect(screen.getByRole('button', { name: 'Check saved transfer' }).matches(':disabled')).toBe(false));
const check = async () => { await settled(); await userEvent.click(screen.getByRole('button', { name: 'Check saved transfer' })); await waitFor(() => expect(screen.queryByRole('button', { name: 'Check saved transfer' })?.matches(':disabled') ?? false).toBe(false)); };
const reference = () => Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.getItem(sessionStorage.key(i)!)!);

it('keeps the original transfer through a lost create response and sends only the exact checked draft after deliberate action', async () => {
  createMode = 'after'; const { onDone } = await send();
  await screen.findByText('Was the transfer saved?'); expect(creates).toHaveLength(1); expect(submits).toHaveLength(0);
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this fictional transfer intention');
  expect(screen.getByLabelText('Note').matches(':disabled')).toBe(true);
  expect(reference()).toEqual([expect.stringMatching(/^[\da-f-]{36}$/i)]);
  expect(creates[0]).toMatchObject({ expectedOperatorId: owner.id, requestId: reference()[0], fromProjectId: a.id, toProjectId: b.id });
  await check(); await screen.findByRole('button', { name: 'Send saved draft for approval' }); expect(submits).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Send saved draft for approval' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: saved!.id, status: 'submitted' })));
  expect(creates).toHaveLength(1); expect(submits).toEqual([{ expectedUpdatedAt: stamp, expectedOperatorId: owner.id }]); expect(reference()).toEqual([]);
});
it('retries only the same nonce and original payload after an absent lookup without automatically submitting its replay', async () => {
  createMode = 'before'; await send(); await screen.findByText('Was the transfer saved?'); await check();
  const retry = await screen.findByRole('button', { name: 'Retry same transfer' }); expect(creates).toHaveLength(1);
  await userEvent.click(retry); await screen.findByRole('button', { name: 'Review saved transfer' });
  expect(creates).toHaveLength(2); expect(creates[1]).toEqual(creates[0]); expect(submits).toHaveLength(0);
});
it.each(['before', 'after'] as const)('recovers a lost submit %s commit with no duplicate create or automatic resubmit', async timing => {
  submitMode = timing; const { onDone } = await send(); await screen.findByText('Was the transfer saved?');
  expect(creates).toHaveLength(1); expect(submits).toHaveLength(1); await check();
  await screen.findByRole('button', { name: 'Review saved transfer' }); expect(submits).toHaveLength(1);
  if (timing === 'after') { expect(screen.queryByRole('button', { name: 'Send saved draft for approval' })).toBeNull(); await userEvent.click(screen.getByRole('button', { name: 'Review saved transfer' })); }
  else { await userEvent.click(await screen.findByRole('button', { name: 'Send saved draft for approval' })); }
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1)); expect(creates).toHaveLength(1); expect(submits).toHaveLength(timing === 'after' ? 1 : 2);
});
it('does not overwrite or submit a changed saved draft during recovery', async () => {
  createMode = 'after'; await send(); await screen.findByText('Was the transfer saved?');
  saved = { ...saved!, note: 'New saved route instructions', updatedAt: '2026-12-13T01:00:02.000Z' }; await check();
  await screen.findByRole('button', { name: 'Review saved transfer' }); expect(screen.queryByRole('button', { name: 'Send saved draft for approval' })).toBeNull();
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this fictional transfer intention'); expect(creates).toHaveLength(1); expect(submits).toHaveLength(0);
});
it('restores only its opaque reference on a cold reload and opens the current submitted transfer without writes', async () => {
  const key = crypto.randomUUID(); sessionStorage.setItem('aghora.stock-transfer.pending.' + owner.id, key);
  saved = { ...record({ requestId: key, transferDate: todayIst(), note: 'Current saved transfer', vehicleNo: null, lines: [{ itemId, qty: '2' }] }), status: 'submitted' };
  const { onDone } = mount(); await check();
  const review = await screen.findByRole('button', { name: 'Review saved transfer' });
  expect(screen.queryByText('Was the transfer saved?')).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'From site' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  await userEvent.click(review);
  await waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: saved!.id, status: 'submitted', note: 'Current saved transfer' }))); expect(creates).toHaveLength(0); expect(submits).toHaveLength(0);
});
it('keeps an absent cold reference recoverable when deliberately starting a different transfer', async () => {
  const key = crypto.randomUUID(); sessionStorage.setItem('aghora.stock-transfer.pending.' + owner.id, key);
  mount(); await check();
  await userEvent.click(await screen.findByRole('button', { name: 'Start a different transfer' }));
  await screen.findByRole('button', { name: 'Check earlier transfer' });
  expect(reference().join('')).toContain(key); expect(reference().join('')).not.toContain('fromProjectId'); expect(creates).toHaveLength(0);
  await fill(); await userEvent.click(screen.getByRole('button', { name: 'Save draft' })); await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]!.requestId).not.toBe(key); expect(reference().join('')).toContain(key);
});
it('blocks duplicate synchronous submission and freezes fields while creation is pending', async () => {
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  server.use(http.post('/api/stock-transfers', async ({ request }) => { const body = await request.json() as Record<string, unknown>; creates.push(body); await held; saved = record(body); return HttpResponse.json(saved, { status: 201 }); }));
  const { onDone } = mount(); await fill(); const form = screen.getByLabelText('Note').closest('form')!;
  await act(async () => { fireEvent.submit(form); fireEvent.submit(form); }); await waitFor(() => expect(creates).toHaveLength(1));
  expect(screen.getByLabelText('Note').matches(':disabled')).toBe(true); expect(screen.getByRole('combobox', { name: 'From site' }).matches(':disabled')).toBe(true);
  release(); await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1)); expect(creates).toHaveLength(1); expect(submits).toHaveLength(1);
});

it('keeps the exact in-memory intention across same-tab remount even when the sending stock has since been exhausted', async () => {
  createMode = 'after'; const first = await send(); const key = String(creates[0]!.requestId);
  first.unmount(); stockQty = '0.000'; const second = mount();
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this fictional transfer intention');
  expect(screen.getByRole('textbox', { name: /Quantity/ })).toHaveProperty('value', '4.5');
  await check(); await screen.findByRole('button', { name: 'Review saved transfer' });
  expect(creates).toHaveLength(1); expect(submits).toHaveLength(0); expect(reference()).toEqual([key]);
  await userEvent.click(screen.getByRole('button', { name: 'Review saved transfer' })); await waitFor(() => expect(second.onDone).toHaveBeenCalledTimes(1));
});
it('hides work and ignores a delayed create reply after same-ID permission downgrade, then requires an explicit check after restoring access', async () => {
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  server.use(http.post('/api/stock-transfers', async ({ request }) => { const body = await request.json() as Record<string, unknown>; creates.push(body); saved = record(body); await held; return HttpResponse.json(saved, { status: 201 }); }));
  const view = mount(); await fill(); await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(creates).toHaveLength(1));
  actor = { ...owner, role: 'accountant' }; act(() => view.client.setQueryData(['me'], actor));
  await waitFor(() => expect(screen.queryByLabelText('Note')).toBeNull()); release(); await waitFor(() => expect(screen.getByRole('button', { name: 'Check saved transfer' }).textContent).toBeTruthy());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); expect(submits).toHaveLength(0); expect(view.onDone).not.toHaveBeenCalled(); expect(reference()).toHaveLength(1);
  actor = owner; act(() => view.client.setQueryData(['me'], owner));
  expect(screen.queryByLabelText('Note')).toBeNull(); await check();
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this fictional transfer intention');
  await screen.findByRole('button', { name: 'Send saved draft for approval' }); expect(submits).toHaveLength(0);
});
it('rejects an older same-ID preflight reply when a newer cached role has lost transfer permission', async () => {
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let reads = 0;
  server.use(http.get('/api/me', async () => { reads++; const openingReply = { ...owner }; await held; return HttpResponse.json(openingReply); }));
  const view = mount(); await fill(); await userEvent.click(screen.getByRole('button', { name: 'Send for approval' })); await waitFor(() => expect(reads).toBe(1));
  actor = { ...owner, role: 'accountant' }; act(() => view.client.setQueryData(['me'], actor)); release();
  await act(async () => { await held; await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(creates).toHaveLength(0); expect(submits).toHaveLength(0); expect(view.client.getQueryData(['me'])).toMatchObject({ role: 'accountant' }); expect(screen.queryByLabelText('Note')).toBeNull(); expect(reference()).toHaveLength(1);
});
it('conceals retained work after source access is removed on refocus and does not revive it on a transient outage', async () => {
  const view = mount(); await fill();
  server.use(http.get('/api/projects', () => HttpResponse.json([])));
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await waitFor(() => expect(screen.queryByLabelText('Note')).toBeNull());
  server.use(http.get('/api/projects', () => HttpResponse.json({ code: 'UNAVAILABLE', message: 'Project check temporarily unavailable' }, { status: 503 })));
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await screen.findByText('Project check temporarily unavailable'); expect(screen.queryByLabelText('Note')).toBeNull(); expect(creates).toHaveLength(0); expect(submits).toHaveLength(0);
  server.use(http.get('/api/projects', () => HttpResponse.json([a, b]))); await check();
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this fictional transfer intention'); expect(view.onDone).not.toHaveBeenCalled();
});
it('retains text and conceals stock amounts on a transient focus failure without automatically writing', async () => {
  const view = mount(); await fill(); stockStatus = 503;
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await screen.findByText('Transfer stock read interrupted'); expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this fictional transfer intention');
  expect(screen.getByRole('textbox', { name: /Quantity/ })).toHaveProperty('value', '4.5'); expect(screen.queryByRole('option', { name: /10 bag/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Send for approval' }).matches(':disabled')).toBe(true); expect(creates).toHaveLength(0);
  stockStatus = 200; await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send for approval' }).matches(':disabled')).toBe(false)); expect(view.onDone).not.toHaveBeenCalled();
});
it('unlocks an explicitly rejected creation for correction without discarding the entered draft', async () => {
  createMode = 'reject'; const view = mount(); await fill(); await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByText('Review the transfer date'); expect(reference()).toEqual([]); expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this fictional transfer intention');
  expect(screen.getByLabelText('Note').matches(':disabled')).toBe(false); await userEvent.type(screen.getByLabelText('Note'), ' corrected'); expect(creates).toHaveLength(1); expect(view.onDone).not.toHaveBeenCalled();
});
it('refuses a lookup result for another nonce without clearing the unresolved reference or submitting', async () => {
  createMode = 'after'; const view = await send(); const key = reference()[0]!;
  saved = { ...saved!, requestId: crypto.randomUUID() };
  server.use(http.get('/api/stock-transfers/requests/:requestId', () => HttpResponse.json(saved)));
  await check(); await screen.findByText(/unexpected answer about this transfer/);
  expect(screen.queryByRole('button', { name: 'Review saved transfer' })).toBeNull(); expect(submits).toHaveLength(0); expect(reference()).toEqual([key]); expect(view.onDone).not.toHaveBeenCalled();
});

it('does not disclose or replay a pending transfer after reload under the same ID with a downgraded role', async () => {
  const key = crypto.randomUUID(); sessionStorage.setItem('aghora.stock-transfer.pending.' + owner.id, key);
  saved = record({ requestId: key, transferDate: todayIst(), note: 'Saved private transfer', vehicleNo: null, lines: [{ itemId, qty: '2' }] });
  actor = { ...owner, role: 'accountant' }; const view = mount();
  await check(); expect(lookups).toHaveLength(0); expect(creates).toHaveLength(0); expect(submits).toHaveLength(0); expect(screen.queryByLabelText('Note')).toBeNull(); expect(screen.queryByText('Saved private transfer')).toBeNull(); expect(reference()).toEqual([key]);
  actor = owner; act(() => view.client.setQueryData(['me'], owner)); await check();
  await screen.findByRole('button', { name: 'Review saved transfer' }); expect(screen.queryByRole('button', { name: 'Send saved draft for approval' })).toBeNull(); expect(submits).toHaveLength(0);
});
it('keeps the original operator and reference when a silent account switch is discovered before creating', async () => {
  const view = mount(); await fill(); actor = user('owner'); await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await screen.findByText(/site access or role changed while this transfer was open/);
  await waitFor(() => expect(screen.queryByLabelText('Note')).toBeNull()); expect(creates).toHaveLength(0); expect(submits).toHaveLength(0); expect(reference()).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Check saved transfer' }).matches(':disabled')).toBe(true);
  const originalKey = reference()[0]; actor = owner; act(() => view.client.setQueryData(['me'], owner)); await check();
  await userEvent.click(await screen.findByRole('button', { name: 'Retry same transfer' })); await screen.findByRole('button', { name: 'Review saved transfer' });
  expect(creates).toHaveLength(1); expect(creates[0]).toMatchObject({ requestId: originalKey, expectedOperatorId: owner.id }); expect(submits).toHaveLength(0);
});
it('does not write until the original opaque reference can be retained and never loses it after a storage error', async () => {
  const originalSet = Storage.prototype.setItem;
  const fault = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) { if (key.startsWith('aghora.stock-transfer.pending.')) throw new Error('No session storage'); originalSet.call(this, key, value); });
  const view = mount(); await fill(); await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await screen.findByText('The recovery reference could not be retained. Keep this page open and check it before continuing.');
  expect(creates).toHaveLength(0); expect(submits).toHaveLength(0); expect(screen.getByLabelText('Note').matches(':disabled')).toBe(true);
  fault.mockRestore(); await check(); await userEvent.click(await screen.findByRole('button', { name: 'Retry same transfer' })); await screen.findByRole('button', { name: 'Review saved transfer' });
  expect(creates).toHaveLength(1); expect(lookups[0]!.pathname).toContain(String(creates[0]!.requestId)); expect(reference()).toEqual([creates[0]!.requestId]); expect(submits).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Review saved transfer' })); await waitFor(() => expect(view.onDone).toHaveBeenCalledTimes(1)); expect(reference()).toEqual([]);
});
it('can review the exact saved record after its receiving site becomes inactive without replacing or resubmitting it', async () => {
  createMode = 'after'; const view = await send();
  server.use(http.get('/api/site/sites', () => HttpResponse.json([a])));
  await check(); await screen.findByRole('button', { name: 'Review saved transfer' });
  expect(screen.getByRole('combobox', { name: 'To site' })).toHaveProperty('value', b.id);
  await userEvent.click(screen.getByRole('button', { name: 'Review saved transfer' }));
  await waitFor(() => expect(view.onDone).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: saved!.id, toProjectId: b.id })));
  expect(creates).toHaveLength(1); expect(submits).toHaveLength(0);
});
it('keeps retained fields private after a definitive read loss followed by remount and a transient failure', async () => {
  createMode = 'after'; const first = await send(); stockStatus = 403;
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await waitFor(() => expect(screen.queryByLabelText('Note')).toBeNull()); first.unmount();
  stockStatus = 503; mount(); await screen.findByText('Transfer stock read interrupted');
  expect(screen.queryByLabelText('Note')).toBeNull(); expect(screen.queryByRole('button', { name: 'Retry same transfer' })).toBeNull();
  expect(creates).toHaveLength(1); expect(submits).toHaveLength(0);
  stockStatus = 200; await check(); expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this fictional transfer intention');
  await screen.findByRole('button', { name: 'Review saved transfer' });
});

it('allows read-only review after reassignment to the receiving site without exposing the original local fields', async () => {
  createMode = 'after';
  const view = await send();
  actor = { ...owner, role: 'supervisor', projectIds: [b.id] };
  act(() => view.client.setQueryData(['me'], actor));
  await waitFor(() => expect(screen.queryByLabelText('Note')).toBeNull());
  await check();
  expect(lookups).toHaveLength(1);
  expect(screen.queryByLabelText('Note')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send saved draft for approval' })).toBeNull();
  await userEvent.click(await screen.findByRole('button', { name: 'Review saved transfer' }));
  await waitFor(() => expect(view.onDone).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: saved!.id })));
  expect(creates).toHaveLength(1);
  expect(submits).toHaveLength(0);
});
