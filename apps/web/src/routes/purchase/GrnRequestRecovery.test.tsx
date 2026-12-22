import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { shiftDays, todayIst } from '../../workflow';
import { GrnForm } from './GrnForm';
import { PO_LISTS_KEY, poKey, type PoDetail, type PoSummary } from './types';

const server = setupServer();
const owner = user('owner');
const keyFor = (actor = owner.id, po = id) => `aghora.grn-request.${actor}.${po}`;
let lookup: Record<string, unknown> | null, lookupFails: boolean, lookups: string[];
const id = newId(), lineId = newId(), draftId = newId();
const photo = new File(['fictional delivery photo'], 'fictional-challan.png', { type: 'image/png' });
let order: PoDetail, orderList: PoSummary[];
let listFails: boolean, detailFails: boolean;
let creates: Record<string, unknown>[], patches: Record<string, unknown>[];
let submits: number, uploads: number;
const saved = (status = 'draft') => ({ ...(patches.at(-1) ?? creates.at(-1)), id: draftId, purchaseOrderId: id, createdBy: owner.id, attachments: [], status, docNo: status === 'posted' ? 'GRN/26-27/00123' : null });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  lookup = null; lookupFails = false; lookups = [];
  listFails = false; detailFails = false; creates = []; patches = []; submits = 0; uploads = 0;
  order = {
    id, docNo: 'PO/26-27/00088', vendorId: newId(), vendorName: 'Fictional delivery vendor', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
    poDate: '2026-12-13', expectedDate: '2026-12-18', placeOfSupply: '23', interState: false, terms: null, notes: null, status: 'posted', receiptStatus: 'open', shortCloseReason: null,
    issuedAt: '2026-12-13T04:00:00Z', createdAt: '2026-12-13T03:00:00Z', updatedAt: '2026-12-13T04:00:00Z', createdBy: newId(), vendor: { name: 'Fictional delivery vendor', tradeName: null, phone: null },
    site: { code: PROJECT.code, name: PROJECT.name, siteAddress: 'Fictional site', stateCode: '23' },
    lines: [{ id: lineId, lineNo: 1, itemId: newId(), itemCode: 'FIC-CEMENT', description: 'Fictional cement', hsnSac: null, unit: 'bag', qty: '100.000', receivedQty: '0.000', rejectedQty: '0.000', gstBps: 1800, indentLineId: null, indentId: null, indentNo: null }],
    receipts: [], history: [],
  };
  orderList = [order];
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/grns/requests/:requestId', ({ request }) => { lookups.push(request.url); return lookupFails ? new HttpResponse(null, { status: 503 }) : HttpResponse.json({ delivery: lookup }); }),
    http.get('/api/purchase-orders', () => listFails ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(orderList)),
    http.get('/api/purchase-orders/' + id, () => detailFails ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(order)),
    http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return HttpResponse.json(saved(), { status: 201 }); }),
    http.patch('/api/grns/' + draftId, async ({ request }) => { patches.push(await request.json() as Record<string, unknown>); return HttpResponse.json(saved()); }),
    http.post('/api/grns/' + draftId + '/submit', () => { submits++; return HttpResponse.json(saved('posted')); }),
    http.get('/api/grns/' + draftId, () => HttpResponse.json(saved())),
    http.post('/api/files', () => { uploads++; return HttpResponse.json({ id: newId(), filename: photo.name, mime: photo.type, size: photo.size, uploadedBy: newId(), at: '2026-12-13T04:00:00Z' }, { status: 201 }); }),
  );
});
async function open(initial = true) {
  const qc = testQueryClient(), onDone = vi.fn();
  const rendered = render(<QueryClientProvider client={qc}><GrnForm poId={initial ? id : undefined} onDone={onDone} /></QueryClientProvider>);
  if (!initial) await userEvent.selectOptions(await screen.findByLabelText('Purchase order'), id);
  await userEvent.type(await screen.findByLabelText('Fictional cement received now'), '9.125');
  await userEvent.click(screen.getByRole('button', { name: 'Some of it rejected?' }));
  await userEvent.type(screen.getByLabelText('Rejected (bag)'), '0.125');
  await userEvent.type(screen.getByLabelText('Why?'), 'Fictional damaged packaging');
  await userEvent.type(screen.getByLabelText('Challan no.'), 'FIC-CH-77');
  await userEvent.type(screen.getByLabelText('Vehicle no.'), 'MP04FIC777');
  await userEvent.type(screen.getByLabelText('Note'), 'Keep this delivery note');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), photo);
  return { qc, onDone, unmount: rendered.unmount };
}
function retained() {
  expect(screen.getByLabelText('Purchase order')).toHaveProperty('value', id);
  expect(screen.getByLabelText('Fictional cement received now')).toHaveProperty('value', '9.125');
  expect(screen.getByLabelText('Rejected (bag)')).toHaveProperty('value', '0.125');
  expect(screen.getByLabelText('Why?')).toHaveProperty('value', 'Fictional damaged packaging');
  expect(screen.getByLabelText('Challan no.')).toHaveProperty('value', 'FIC-CH-77');
  expect(screen.getByLabelText('Vehicle no.')).toHaveProperty('value', 'MP04FIC777');
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this delivery note');
  expect(screen.getByRole('img', { name: 'Photo 1' })).toBeTruthy();
}



it('persists a user-and-order scoped UUID before the first CREATE and clears it on normal completion', async () => {
  server.use(http.post('/api/grns', async ({ request }) => {
    const body = await request.json() as Record<string, unknown>; creates.push(body);
    expect(body.requestId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/i));
    expect(sessionStorage.getItem(keyFor())).toBe(body.requestId);
    return HttpResponse.json(saved(), { status: 201 });
  }));
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(creates).toHaveLength(1); expect(submits).toBe(1); expect(uploads).toBe(1);
  expect(sessionStorage.getItem(keyFor())).toBeNull();
  expect(patches).toHaveLength(0);
});

it('keeps all entered fields and File objects, locks the order and reads explicitly after a lost CREATE', async () => {
  server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return new HttpResponse(null, { status: 503 }); }));
  await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByRole('button', { name: 'Check delivery request' }); retained();
  expect(screen.getByLabelText('Purchase order')).toHaveProperty('disabled', true);
  expect(screen.getByLabelText('Fictional cement received now').matches(':disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(lookups).toHaveLength(0); expect(uploads).toBe(0);
  lookupFails = true;
  await userEvent.click(screen.getByRole('button', { name: 'Check delivery request' }));
  await screen.findByText('Could not check this delivery request'); expectEachMessageOnce(document.body); retained();
  expect(creates).toHaveLength(1);
  lookupFails = false; lookup = saved();
  await userEvent.click(screen.getByRole('button', { name: 'Check delivery request' }));
  await screen.findByRole('button', { name: 'Continue saved delivery' }); retained();
  expect(lookups.at(-1)).toContain('purchaseOrderId=' + id);
  expect(uploads).toBe(0); expect(submits).toBe(0);
  await userEvent.click(screen.getByRole('button', { name: 'Continue saved delivery' }));
  expect(creates).toHaveLength(1); expect(patches).toHaveLength(0); expect(uploads).toBe(0); expect(submits).toBe(0);
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(submits).toBe(1));
  expect(creates).toHaveLength(1); expect(patches).toHaveLength(1); expect(uploads).toBe(1);
  expect(patches[0]).not.toHaveProperty('requestId');
});

it('keeps the same UUID after GET-null and retries only through the explicit action without auto-posting', async () => {
  server.use(http.post('/api/grns', async ({ request }) => {
    creates.push(await request.json() as Record<string, unknown>);
    return creates.length === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(saved(), { status: 201 });
  }));
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Check delivery request' }));
  await screen.findByRole('button', { name: 'Retry delivery request' }); retained();
  expect(creates).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Retry delivery request' }));
  await screen.findByRole('button', { name: 'Continue saved delivery' });
  expect(creates).toHaveLength(2);
  expect(creates[1]).toEqual(creates[0]);
  expect(sessionStorage.getItem(keyFor())).toBe(creates[0]?.requestId);
  expect(uploads).toBe(0); expect(submits).toBe(0); expect(onDone).not.toHaveBeenCalled();
});

it.each(['changed', 'uploaded', 'posted', 'cancelled', 'closed order'])('opens a %s receipt for review without overwriting or posting', async scenario => {
  server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return new HttpResponse(null, { status: 503 }); }));
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByRole('button', { name: 'Check delivery request' });
  lookup = saved(scenario === 'posted' ? 'posted' : scenario === 'cancelled' ? 'cancelled' : 'draft');
  if (scenario === 'changed') lookup.notes = 'Another saved note';
  if (scenario === 'uploaded') lookup.attachments = [{ id: newId(), filename: photo.name, mime: photo.type, size: photo.size }];
  if (scenario === 'closed order') order = { ...order, receiptStatus: 'received' };
  await userEvent.click(screen.getByRole('button', { name: 'Check delivery request' }));
  const link = await screen.findByRole('link', { name: 'Open saved delivery' });
  expect(link).toHaveProperty('href', expect.stringContaining('/deliveries/' + draftId));
  expect(screen.queryByRole('button', { name: 'Continue saved delivery' })).toBeNull(); retained();
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(1); expect(patches).toHaveLength(0); expect(uploads).toBe(0); expect(submits).toBe(0);
  expect(onDone).not.toHaveBeenCalled();
  expect(link).toHaveProperty('target', '_blank');
  expect(link.getAttribute('rel')).toContain('noopener');
  expect(screen.getByRole('link', { name: 'Save photo 1' })).toHaveProperty('download', photo.name);
  await userEvent.click(link); retained();
  expect(sessionStorage.getItem(keyFor())).toBe(creates[0]?.requestId);
  expect(onDone).not.toHaveBeenCalled();
});

it('restores only the scoped reference after reload and offers review only for a found draft', async () => {
  server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return new HttpResponse(null, { status: 503 }); }));
  const first = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByRole('button', { name: 'Check delivery request' });
  lookup = saved(); const request = creates[0]?.requestId;
  expect(sessionStorage.getItem(keyFor())).toBe(request);
  first.unmount();
  const onDone = vi.fn();
  render(<QueryClientProvider client={testQueryClient()}><GrnForm poId={id} onDone={onDone} /></QueryClientProvider>);
  await screen.findByText(/entries and photos are not restored after a reload/); expectEachMessageOnce(document.body);
  await userEvent.click(await screen.findByRole('button', { name: 'Check delivery request' }));
  await screen.findByRole('link', { name: 'Open saved delivery' });
  expect(screen.queryByRole('button', { name: 'Continue saved delivery' })).toBeNull();
  expect(screen.queryByRole('img', { name: 'Photo 1' })).toBeNull();
  expect(creates).toHaveLength(1); expect(uploads).toBe(0); expect(submits).toBe(0);
});

it.each([false, true])('distinguishes fresh versus replayed retry after reload and GET-null (replayed=%s)', async replayed => {
  const requestId = crypto.randomUUID(); sessionStorage.setItem(keyFor(), requestId);
  server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return HttpResponse.json({ ...saved(), replayed }, { status: replayed ? 200 : 201 }); }));
  const onDone = vi.fn();
  render(<QueryClientProvider client={testQueryClient()}><GrnForm poId={id} onDone={onDone} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Check delivery request' }));
  await screen.findByRole('button', { name: 'Retry delivery request' });
  await userEvent.type(screen.getByLabelText('Fictional cement received now'), '8.125');
  await userEvent.type(screen.getByLabelText('Note'), 'Fictional rebuilt entry');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), photo);
  await userEvent.click(screen.getByRole('button', { name: 'Retry delivery request' }));
  await screen.findByRole('link', { name: 'Open saved delivery' });
  expect(creates).toHaveLength(1); expect(creates[0]?.requestId).toBe(requestId);
  expect(submits).toBe(0); expect(uploads).toBe(0); expect(onDone).not.toHaveBeenCalled();
  if (replayed) {
    expect(screen.queryByRole('button', { name: 'Continue saved delivery' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open saved delivery' })).toHaveProperty('target', '_blank');
    expect(sessionStorage.getItem(keyFor())).toBe(requestId);
  } else {
    await userEvent.click(screen.getByRole('button', { name: 'Continue saved delivery' }));
    expect(submits).toBe(0); expect(uploads).toBe(0); expect(creates).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(creates).toHaveLength(1); expect(patches).toHaveLength(1); expect(uploads).toBe(1); expect(submits).toBe(1);
    expect(sessionStorage.getItem(keyFor())).toBeNull();
  }
});

it('keeps a request changed rejection unresolved and reads instead of creating a new reference', async () => {
  server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return HttpResponse.json({ code: 'GRN_REQUEST_CHANGED', message: 'Request payload changed.' }, { status: 409 }); }));
  await open(); await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByText('Delivery request changed'); expectEachMessageOnce(document.body); retained();
  expect(sessionStorage.getItem(keyFor())).toBe(creates[0]?.requestId);
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(1);
});

it('clears a definitive create rejection and lets the corrected form create with a new reference', async () => {
  server.use(http.post('/api/grns', async ({ request }) => {
    creates.push(await request.json() as Record<string, unknown>);
    return creates.length === 1 ? HttpResponse.json({ code: 'VALIDATION', message: 'Review the delivery quantity.' }, { status: 422 }) : HttpResponse.json(saved(), { status: 201 });
  }));
  await open(); await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByText('Review the delivery quantity.');
  expect(sessionStorage.getItem(keyFor())).toBeNull(); retained();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(submits).toBe(1));
  expect(creates[1]?.requestId).not.toBe(creates[0]?.requestId);
});

it('does not use references from another account or purchase order', async () => {
  const otherAccount = keyFor(newId()), otherPo = keyFor(owner.id, newId());
  const foreignId = crypto.randomUUID(); sessionStorage.setItem(otherAccount, foreignId); sessionStorage.setItem(otherPo, foreignId);
  const { onDone } = await open();
  expect(screen.queryByRole('button', { name: 'Check delivery request' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(creates[0]?.requestId).not.toBe(foreignId);
  expect(sessionStorage.getItem(otherAccount)).toBe(foreignId); expect(sessionStorage.getItem(otherPo)).toBe(foreignId);
});


it('uses one UUID and CREATE for two submit events before the pending render', async () => {
  const { qc, onDone } = await open();
  const form = screen.getByRole('button', { name: 'Record delivery' }).closest('form')!;
  await act(async () => { fireEvent.submit(form); fireEvent.submit(form); });
  await waitFor(() => expect(qc.getMutationCache().getAll().every(mutation => mutation.state.status !== 'pending')).toBe(true));
  expect(creates).toHaveLength(1); expect(uploads).toBe(1); expect(submits).toBe(1);
  expect(onDone).toHaveBeenCalledTimes(1);
});

it('keeps one request in memory across a remount when browser storage is unavailable', async () => {
  const originalGet = Storage.prototype.getItem, originalSet = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
    if (key.startsWith('aghora.grn-request.')) throw new DOMException('Storage denied', 'SecurityError');
    return originalGet.call(this, key);
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith('aghora.grn-request.')) throw new DOMException('Storage full', 'QuotaExceededError');
    return originalSet.call(this, key, value);
  });
  server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return creates.length === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(saved(), { status: 201 }); }));
  const first = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByRole('button', { name: 'Check delivery request' });
  await screen.findByText(/Keep this form open until the request is confirmed/); expectEachMessageOnce(document.body);
  const originalKey = creates[0]?.requestId;
  expect(originalKey).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/i));
  first.unmount();
  const onDone = vi.fn();
  render(<QueryClientProvider client={testQueryClient()}><GrnForm poId={id} onDone={onDone} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Check delivery request' }));
  await screen.findByRole('button', { name: 'Retry delivery request' });
  await userEvent.type(screen.getByLabelText('Fictional cement received now'), '9.125');
  await userEvent.click(screen.getByRole('button', { name: 'Retry delivery request' }));
  await userEvent.click(await screen.findByRole('link', { name: 'Open saved delivery' }));
  expect(creates).toHaveLength(2); expect(creates[1]?.requestId).toBe(originalKey);
  expect(uploads).toBe(0); expect(submits).toBe(0); expect(onDone).toHaveBeenCalledTimes(1);
});

it('does not clear a newer recovery reference or upload after an old form unmounts during CREATE', async () => {
  let resolve!: (response: Response) => void;
  server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return new Promise<Response>(done => { resolve = done; }); }));
  const first = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(creates).toHaveLength(1));
  const earlyAlert = screen.queryByText('Delivery request not confirmed');
  first.unmount();
  const newer = crypto.randomUUID(); sessionStorage.setItem(keyFor(), newer);
  await act(async () => resolve(HttpResponse.json(saved(), { status: 201 })));
  await waitFor(() => expect(first.qc.getMutationCache().getAll().every(mutation => mutation.state.status !== 'pending')).toBe(true));
  expect(earlyAlert).toBeNull();
  expect(sessionStorage.getItem(keyFor())).toBe(newer);
  expect(uploads).toBe(0); expect(submits).toBe(0); expect(first.onDone).not.toHaveBeenCalled();
});

it.each(['creator', 'purchase order'])('does not hand off a lookup result for another %s', async scope => {
  server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return new HttpResponse(null, { status: 503 }); }));
  await open(); await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByRole('button', { name: 'Check delivery request' });
  lookup = { ...saved(), ...(scope === 'creator' ? { createdBy: newId() } : { purchaseOrderId: newId() }) };
  await userEvent.click(screen.getByRole('button', { name: 'Check delivery request' }));
  await waitFor(() => expect(lookups).toHaveLength(1));
  expect(screen.queryByRole('link', { name: 'Open saved delivery' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Continue saved delivery' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true); retained();
  expect(sessionStorage.getItem(keyFor())).toBe(creates[0]?.requestId);
});

it('clears obsolete retry rejection only after a successful explicit PO eligibility check', async () => {
  server.use(http.post('/api/grns', async ({ request }) => {
    creates.push(await request.json() as Record<string, unknown>);
    return creates.length === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json({ code: 'PO_NOT_OPEN', message: 'Order closed during retry.' }, { status: 409 });
  }));
  await open(); await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Check delivery request' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Retry delivery request' }));
  await screen.findByText('Order no longer open for delivery'); expectEachMessageOnce(document.body); retained();
  expect(sessionStorage.getItem(keyFor())).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Check order again' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', false));
  expect(screen.queryByText('Order closed during retry.')).toBeNull();
});

it.each(['Save draft', 'Record delivery'])('retains the photo and accepted quantity while repairing a future date before %s', async label => {
  const { onDone } = await open();
  const date = screen.getByLabelText('Date received');
  fireEvent.change(date, { target: { value: shiftDays(todayIst(), 1) } });
  await userEvent.click(screen.getByRole('button', { name: label }));
  await screen.findByText('Enter today or an earlier date.');
  retained();
  expect(creates).toHaveLength(0); expect(submits).toBe(0); expect(uploads).toBe(0);
  fireEvent.change(date, { target: { value: todayIst() } });
  await userEvent.click(screen.getByRole('button', { name: label }));
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  expect(creates).toHaveLength(1); expect(uploads).toBe(1);
  expect(submits).toBe(label === 'Save draft' ? 0 : 1);
});

it.each(['new date', 'new quantity'])('preserves the original review and local photos across a draft retry with a %s', async change => {
  const revision = '2026-12-13T04:12:13.000Z';
  let header: string | null = null;
  server.use(
    http.post('/api/grns', async ({ request }) => {
      creates.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({ ...saved(), updatedAt: revision }, { status: 201 });
    }),
    http.post('/api/files', () => { uploads++; return HttpResponse.json({ code: 'UPLOAD_FAILED', message: 'Interrupted photo' }, { status: 422 }); }),
    http.patch('/api/grns/' + draftId, async ({ request }) => {
      header = request.headers.get('if-match');
      patches.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({ code: change === 'new date' ? 'GRN_DATE_CHANGED' : 'GRN_CHANGED', message: 'Delivery changed.' }, { status: 409 });
    }),
  );
  const { onDone } = await open();
  const button = screen.getByRole('button', { name: 'Record delivery' });
  await userEvent.click(button);
  await waitFor(() => expect(uploads).toBe(1));
  await waitFor(() => expect(button).toHaveProperty('disabled', false));
  fireEvent.change(screen.getByLabelText('Date received'), { target: { value: shiftDays(todayIst(), -1) } });
  await userEvent.click(button);
  await waitFor(() => expect(patches).toHaveLength(1));
  expect(header).toBe(JSON.stringify(revision));
  expect(patches[0]).toMatchObject({ expectedGrnDate: todayIst(), grnDate: shiftDays(todayIst(), -1) });
  const review = await screen.findByRole('link', { name: 'Review saved delivery' });
  expect(review.getAttribute('href')).toBe('/deliveries/' + draftId);
  expect(review.getAttribute('target')).toBe('_blank');
  retained();
  expect(button).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(1); expect(uploads).toBe(1); expect(submits).toBe(0);
  expect(onDone).not.toHaveBeenCalled();
});

it('reviews a changed delivery if another tab corrects the quantity while a photo is uploading', async () => {
  const revision = '2026-12-13T04:12:13.000Z';
  let header: string | null = null;
  server.use(
    http.post('/api/grns', async ({ request }) => {
      creates.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({ ...saved(), updatedAt: revision }, { status: 201 });
    }),
    http.post('/api/grns/' + draftId + '/submit', ({ request }) => {
      submits++;
      header = request.headers.get('if-match');
      return HttpResponse.json({ code: 'GRN_CHANGED', message: 'Delivery changed.' }, { status: 409 });
    }),
  );
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByRole('link', { name: 'Review saved delivery' });
  expect(header).toBe(JSON.stringify(revision));
  retained();
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(1); expect(uploads).toBe(1); expect(submits).toBe(1);
  expect(patches).toHaveLength(0); expect(onDone).not.toHaveBeenCalled();
});
