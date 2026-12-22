import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { GrnForm } from './GrnForm';
import { PO_LISTS_KEY, poKey, type PoDetail, type PoSummary } from './types';

const server = setupServer();
const grnUser = user('owner');
const id = newId(), lineId = newId(), draftId = newId();
const photo = new File(['fictional delivery photo'], 'fictional-challan.png', { type: 'image/png' });
let order: PoDetail, orderList: PoSummary[];
let listFails: boolean, detailFails: boolean;
let creates: Record<string, unknown>[], patches: Record<string, unknown>[];
let submits: number, uploads: number;
const saved = (status = 'draft') => ({ ...(patches.at(-1) ?? creates.at(-1)), id: draftId, purchaseOrderId: id, status, docNo: status === 'posted' ? 'GRN/26-27/00123' : null });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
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
    http.get('/api/me', () => HttpResponse.json(grnUser)),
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
  render(<QueryClientProvider client={qc}><GrnForm poId={initial ? id : undefined} onDone={onDone} /></QueryClientProvider>);
  if (!initial) await userEvent.selectOptions(await screen.findByLabelText('Purchase order'), id);
  await userEvent.type(await screen.findByLabelText('Fictional cement received now'), '9.125');
  await userEvent.type(screen.getByLabelText('Challan no.'), 'FIC-CH-77');
  await userEvent.type(screen.getByLabelText('Vehicle no.'), 'MP04FIC777');
  await userEvent.type(screen.getByLabelText('Note'), 'Keep this delivery note');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), photo);
  return { qc, onDone };
}
function retained() {
  expect(screen.getByLabelText('Purchase order')).toHaveProperty('value', id);
  expect(screen.getByLabelText('Fictional cement received now')).toHaveProperty('value', '9.125');
  expect(screen.getByLabelText('Challan no.')).toHaveProperty('value', 'FIC-CH-77');
  expect(screen.getByLabelText('Vehicle no.')).toHaveProperty('value', 'MP04FIC777');
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this delivery note');
  expect(screen.getByRole('img', { name: 'Photo 1' })).toBeTruthy();
}

it('keeps the selected order and entered delivery when background lists and detail lookups fail', async () => {
  const { qc } = await open(false);
  listFails = true; detailFails = true;
  await act(async () => { await qc.refetchQueries({ queryKey: PO_LISTS_KEY }); await qc.refetchQueries({ queryKey: poKey(id) }); });
  retained();
  expect(await screen.findByRole('button', { name: 'Check order again' })).toBeTruthy();
  expect(creates).toHaveLength(0);
  expect(uploads).toBe(0);
});

it('keeps a closed selected order visible and requires an explicit successful recheck before either save action', async () => {
  const { qc } = await open(false);
  order = { ...order, status: 'cancelled' };
  orderList = [];
  await act(async () => { await qc.refetchQueries({ queryKey: PO_LISTS_KEY }); await qc.refetchQueries({ queryKey: poKey(id) }); });
  await screen.findByText('Order no longer open for delivery'); expectEachMessageOnce(document.body);
  expect(screen.getByRole('region', { name: 'Delivery order recovery' })).toBe(document.activeElement);
  retained();
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  order = { ...order, status: 'posted' };
  orderList = [order];
  await act(async () => { await qc.refetchQueries({ queryKey: poKey(id) }); });
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('button', { name: 'Check order again' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', false));
  retained();
  expect(creates).toHaveLength(0);
});

it.each(['create', 'submit'] as const)('blocks repeated %s after PO_NOT_OPEN, preserves work and checks only by GET', async stage => {
  const notOpen = () => HttpResponse.json({ code: 'PO_NOT_OPEN', message: 'The order is no longer open.' }, { status: 409 });
  if (stage === 'create') server.use(http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return notOpen(); }));
  else server.use(http.post('/api/grns/' + draftId + '/submit', () => { submits++; return notOpen(); }));
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByText('Order no longer open for delivery'); expectEachMessageOnce(document.body);
  expect(screen.getByRole('region', { name: 'Delivery order recovery' })).toBe(document.activeElement);
  retained();
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  detailFails = true;
  await userEvent.click(screen.getByRole('button', { name: 'Check order again' }));
  await screen.findByText('Could not check this purchase order'); expectEachMessageOnce(document.body);
  retained();
  expect(creates).toHaveLength(1);
  expect(onDone).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  detailFails = false;
  server.use(
    http.post('/api/grns', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return HttpResponse.json(saved(), { status: 201 }); }),
    http.post('/api/grns/' + draftId + '/submit', () => { submits++; return HttpResponse.json(saved('posted')); }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Check order again' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', false));
  retained();
  expect(screen.queryByText('The order is no longer open.')).toBeNull();
  expect(screen.queryByText('Order no longer open for delivery')).toBeNull();
  expect(creates).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ status: 'posted' })));
  expect(creates).toHaveLength(stage === 'create' ? 2 : 1);
  expect(patches).toHaveLength(stage === 'create' ? 0 : 1);
  expect(uploads).toBe(1);
});

it('reuses a saved draft and uploaded evidence after an ordinary failed post', async () => {
  server.use(http.post('/api/grns/' + draftId + '/submit', () => {
    submits++;
    return submits === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(saved('posted'));
  }));
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByText('Delivery remains a draft'); expectEachMessageOnce(document.body);
  expect(submits).toBe(1);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', false));
  retained();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(creates).toHaveLength(1);
  expect(patches).toHaveLength(1);
  expect(uploads).toBe(1);
  expect(submits).toBe(2);
});


it('describes a delayed eligibility check as checking after a read failure without calling the order closed', async () => {
  const { qc } = await open();
  detailFails = true;
  await act(async () => { await qc.refetchQueries({ queryKey: poKey(id) }); });
  await screen.findByText('Could not check this purchase order'); expectEachMessageOnce(document.body);
  let resolve!: (response: Response) => void;
  server.use(http.get('/api/purchase-orders/' + id, () => new Promise<Response>(done => { resolve = done; })));
  await userEvent.click(screen.getByRole('button', { name: 'Check order again' }));
  await screen.findByText('Checking the purchase order…');
  expect(screen.queryByText('Order no longer open for delivery')).toBeNull();
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  retained();
  await act(async () => resolve(HttpResponse.json(order)));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', false));
  expect(creates).toHaveLength(0);
});

it('keeps legacy partial order responses compatible during ordinary draft save', async () => {
  server.use(http.get('/api/purchase-orders/' + id, () => {
    const { status: _status, receiptStatus: _receiptStatus, ...legacy } = order;
    return HttpResponse.json(legacy);
  }));
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' })));
  expect(creates).toHaveLength(1);
  expect(submits).toBe(0);
  expect(uploads).toBe(1);
});

it('requires a complete eligible response on recheck instead of trusting an unknown or closed status', async () => {
  server.use(http.post('/api/grns', () => HttpResponse.json({ code: 'PO_NOT_OPEN', message: 'The order is no longer open.' }, { status: 409 })));
  await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByText('Order no longer open for delivery'); expectEachMessageOnce(document.body);
  server.use(http.get('/api/purchase-orders/' + id, () => {
    const { status: _status, receiptStatus: _receiptStatus, ...legacy } = order;
    return HttpResponse.json(legacy);
  }));
  await userEvent.click(screen.getByRole('button', { name: 'Check order again' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check order again' })).toHaveProperty('disabled', false));
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  order = { ...order, receiptStatus: 'short_closed' };
  server.use(http.get('/api/purchase-orders/' + id, () => HttpResponse.json(order)));
  await userEvent.click(screen.getByRole('button', { name: 'Check order again' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check order again' })).toHaveProperty('disabled', false));
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  retained();
});


it.each(['503', 'network', 'normalized'] as const)('recovers the exact posted delivery after ambiguous %s without a second write even if it completed the order', async failure => {
  server.use(
    http.post('/api/grns/' + draftId + '/submit', () => {
      submits++;
      return failure === 'network' ? HttpResponse.error() : new HttpResponse(null, { status: 503 });
    }),
    http.get('/api/grns/' + draftId, () => {
      const result = saved('posted');
      return HttpResponse.json(failure === 'normalized' ? { ...result, vehicleNo: 'MP04FIC777', lines: [{ poLineId: lineId, receivedQty: '009.125', rejectedQty: '0.000', rejectReason: null }] } : result);
    }),
  );
  const { qc, onDone } = await open();
  if (failure === 'normalized') {
    await userEvent.clear(screen.getByLabelText('Vehicle no.'));
    await userEvent.type(screen.getByLabelText('Vehicle no.'), '  mp04fic777  ');
  }
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  order = { ...order, receiptStatus: 'received' };
  await act(async () => { await qc.refetchQueries({ queryKey: poKey(id) }); });
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ id: draftId, purchaseOrderId: id, status: 'posted' })));
  expect(creates).toHaveLength(1);
  expect(patches).toHaveLength(0);
  expect(submits).toBe(1);
  expect(uploads).toBe(1);
  if (failure === 'normalized') expect(creates[0]?.vehicleNo).toBe('MP04FIC777');
});

it('keeps writes blocked during automatic readback and uses a GET-only manual check after a failed readback on a completed order', async () => {
  let resolve!: (response: Response) => void;
  server.use(
    http.post('/api/grns/' + draftId + '/submit', () => { submits++; return new HttpResponse(null, { status: 503 }); }),
    http.get('/api/grns/' + draftId, () => new Promise<Response>(done => { resolve = done; })),
  );
  const { qc, onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByText('Checking delivery status');
  retained();
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  order = { ...order, receiptStatus: 'received' };
  await act(async () => { await qc.refetchQueries({ queryKey: poKey(id) }); resolve(new HttpResponse(null, { status: 503 })); });
  await screen.findByText('Delivery status not confirmed'); expectEachMessageOnce(document.body);
  expect(screen.getByRole('region', { name: 'Delivery recovery' })).toBe(document.activeElement);
  retained();
  expect(onDone).not.toHaveBeenCalled();
  server.use(http.get('/api/grns/' + draftId, () => HttpResponse.json(saved('posted'))));
  await userEvent.click(screen.getByRole('button', { name: 'Check delivery again' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ id: draftId, status: 'posted' })));
  expect(creates).toHaveLength(1);
  expect(patches).toHaveLength(0);
  expect(submits).toBe(1);
  expect(uploads).toBe(1);
});

it.each(['wrong id', 'wrong order', 'wrong quantities', 'cancelled', 'unknown'] as const)('does not accept %s in submit readback or enable writes after only an order check', async mismatch => {
  const wrong = () => {
    const result = saved('posted');
    if (mismatch === 'wrong id') return { ...result, id: newId() };
    if (mismatch === 'wrong order') return { ...result, purchaseOrderId: newId() };
    if (mismatch === 'wrong quantities') return { ...result, lines: [{ poLineId: lineId, receivedQty: '9.126', rejectedQty: '0', rejectReason: null }] };
    if (mismatch === 'cancelled') return { ...result, status: 'cancelled' };
    return { id: draftId };
  };
  server.use(
    http.post('/api/grns/' + draftId + '/submit', () => { submits++; return new HttpResponse(null, { status: 503 }); }),
    http.get('/api/grns/' + draftId, () => HttpResponse.json(wrong())),
  );
  const { qc, onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByText('Delivery status not confirmed'); expectEachMessageOnce(document.body);
  retained();
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  order = { ...order, receiptStatus: 'received' };
  await act(async () => { await qc.refetchQueries({ queryKey: poKey(id) }); });
  await userEvent.click(await screen.findByRole('button', { name: 'Check order again' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check order again' })).toHaveProperty('disabled', false));
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('button', { name: 'Check delivery again' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check delivery again' })).toHaveProperty('disabled', false));
  expect(onDone).not.toHaveBeenCalled();
  expect(patches).toHaveLength(0);
  expect(creates).toHaveLength(1);
  expect(submits).toBe(1);
});

it('does not infer an existing draft after an ambiguous creation without a returned id', async () => {
  let reads = 0;
  server.use(
    http.post('/api/grns', () => new HttpResponse(null, { status: 503 })),
    http.get('/api/grns/' + draftId, () => { reads++; return HttpResponse.json(saved('posted')); }),
  );
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByRole('button', { name: 'Check delivery request' });
  expect(screen.getByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
  expect(reads).toBe(0);
  expect(onDone).not.toHaveBeenCalled();
  expect(submits).toBe(0);
});


it.each(['patch', 'submit'] as const)('recovers a matching posted GRN when a concurrent post appears as a %s conflict after draft readback', async stage => {
  let reads = 0;
  server.use(
    http.get('/api/grns/' + draftId, () => { reads++; return HttpResponse.json(saved(reads === 1 ? 'draft' : 'posted')); }),
    http.patch('/api/grns/' + draftId, async ({ request }) => {
      patches.push(await request.json() as Record<string, unknown>);
      return stage === 'patch' ? HttpResponse.json({ code: 'NOT_EDITABLE', message: 'Only drafts can be edited.' }, { status: 409 }) : HttpResponse.json(saved());
    }),
    http.post('/api/grns/' + draftId + '/submit', () => {
      submits++;
      return submits === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json({ code: 'INVALID_TRANSITION', message: 'Delivery already posted.' }, { status: 409 });
    }),
  );
  const { onDone } = await open();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await screen.findByText('Delivery remains a draft'); expectEachMessageOnce(document.body);
  expect(onDone).not.toHaveBeenCalled();
  retained();
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ id: draftId, status: 'posted' })));
  expect(reads).toBe(2);
  expect(creates).toHaveLength(1);
  expect(patches).toHaveLength(1);
  expect(submits).toBe(stage === 'patch' ? 1 : 2);
  expect(uploads).toBe(1);
});

it('uploads the shrunk photo', async () => {
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close: () => {} })));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ drawImage: () => {} }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb) {
    cb(new Blob([`${this.width}x${this.height}`], { type: 'image/jpeg' }));
  });
  // The file handed to the upload's form data.
  const sent: File[] = [];
  const append = FormData.prototype.append as (name: string, value: string | Blob, filename?: string) => void;
  vi.spyOn(FormData.prototype, 'append').mockImplementation(function (this: FormData, name: string, value: string | Blob, filename?: string) {
    if (name === 'file') sent.push(value as File);
    if (filename === undefined) append.call(this, name, value);
    else append.call(this, name, value, filename);
  });
  server.use(
    http.post('/api/files', () => {
      return HttpResponse.json({ id: newId(), filename: 'IMG_3.jpg', mime: 'image/jpeg', size: 9, uploadedBy: newId(), at: '2026-12-13T04:00:00Z' }, { status: 201 });
    }),
  );
  const qc = testQueryClient(), onDone = vi.fn();
  render(<QueryClientProvider client={qc}><GrnForm poId={id} onDone={onDone} /></QueryClientProvider>);
  await userEvent.type(await screen.findByLabelText('Fictional cement received now'), '10');
  await userEvent.upload(screen.getByLabelText(/Take a photo/), new File([new Uint8Array(2048)], 'IMG_3.jpg', { type: 'image/jpeg' }));
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  vi.unstubAllGlobals();
  expect(sent).toHaveLength(1);
  expect(sent[0]!.name).toBe('IMG_3.jpg');
  expect(await sent[0]!.text()).toBe('1600x1200');
});
