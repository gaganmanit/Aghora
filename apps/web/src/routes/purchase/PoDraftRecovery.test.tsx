import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { PoForm } from './PoForm';
import { poKey, type Item, type PoDetail, type VendorRow } from './types';

const server = setupServer(), owner = user('owner');
const id = newId(), itemId = newId(), vendorId = newId();
const T0 = '2026-12-13T00:00:00.000Z', T1 = '2026-12-13T00:00:01.000Z';
const item: Item = { id: itemId, code: 'FIC-CEM', name: 'Fictional cement', category: 'material', uom: 'bag', hsnSac: null, gstBps: 1800, reorderLevel: null, active: true, createdAt: T0 };
const vendor: VendorRow = { id: vendorId, name: 'Fictional supplier', tradeName: null, gstin: null, pan: null, stateCode: '23', phone: null, address: null, creditDays: 30, verificationStatus: 'verified', verifiedAt: T0, active: true, itemCount: 1, openOrders: 0, openValuePaise: 0 };
let current: PoDetail, writes: Array<{ id: string; body: Record<string, unknown> }>, reads: string[];
let readFails: boolean;
function draft(): PoDetail {
  return {
    id, docNo: null, vendorId, vendorName: vendor.name, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
    poDate: '2026-12-12', expectedDate: null, placeOfSupply: '23', interState: false, terms: null, notes: 'Original internal note', status: 'draft', receiptStatus: 'open', shortCloseReason: null,
    issuedAt: null, createdAt: T0, updatedAt: T0, createdBy: owner.id, createdByName: owner.name, createdByRole: 'owner',
    vendor: { name: vendor.name, tradeName: null, phone: null }, site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
    lines: [{ id: newId(), lineNo: 1, itemId, itemCode: item.code, description: item.name, hsnSac: null, unit: item.uom, qty: '10.000', ratePaise: 32500, gstBps: 1800, receivedQty: '0.000', rejectedQty: '0.000', indentLineId: null, indentId: null, indentNo: null }],
    receipts: [], history: [],
  };
}
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); setTokens({ accessToken: 'test', refreshToken: 'test' });
  current = draft(); writes = []; reads = []; readFails = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/items', () => HttpResponse.json([item])),
    http.get('/api/vendors', () => HttpResponse.json([vendor])),
    http.get('/api/vendor-items', () => HttpResponse.json([])),
    http.get('/api/purchase-orders/:id', ({ params }) => { reads.push(String(params.id)); return readFails ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(current); }),
    http.patch('/api/purchase-orders/:id', async ({ params, request }) => { writes.push({ id: String(params.id), body: await request.json() as Record<string, unknown> }); return HttpResponse.json({ ...current, updatedAt: T1 }); }),
  );
});
function open(po = current) {
  const qc = testQueryClient(), onSaved = vi.fn();
  const view = render(<QueryClientProvider client={qc}><PoForm po={po} onSaved={onSaved} /></QueryClientProvider>);
  return { qc, onSaved, update: (next: PoDetail) => view.rerender(<QueryClientProvider client={qc}><PoForm po={next} onSaved={onSaved} /></QueryClientProvider>) };
}
async function edit() {
  await screen.findByLabelText('Line 1 quantity');
  for (const [label, value] of [['Line 1 quantity', '8.125'], ['Line 1 rate', '432.10'], ['Line 1 description', 'Negotiated fictional cement'], ['Terms', 'Entered delivery terms'], ['Note for the approver (optional)', 'Keep my negotiation note']]) {
    await userEvent.clear(screen.getByLabelText(label!)); await userEvent.type(screen.getByLabelText(label!), value!);
  }
}
function retained() {
  expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '8.125');
  expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '432.10');
  expect(screen.getByLabelText('Line 1 description')).toHaveProperty('value', 'Negotiated fictional cement');
  expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'Entered delivery terms');
  expect(screen.getByLabelText('Note for the approver (optional)')).toHaveProperty('value', 'Keep my negotiation note');
}
const fresh = () => ({ ...current, updatedAt: T1, terms: 'Saved terms from another tab', notes: 'Saved note from another tab', lines: [{ ...current.lines[0]!, qty: '6.250', description: 'Saved fictional cement', ratePaise: 41000 }] });

it('preserves null dates and terms and sends the captured original timestamp with an ordinary draft patch', async () => {
  const { onSaved } = open();
  expect(await screen.findByLabelText('Expected delivery')).toHaveProperty('value', '');
  expect(screen.getByLabelText('Terms')).toHaveProperty('value', '');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ id, body: { expectedUpdatedAt: T0, expectedDate: null, terms: null } });
});

it('keeps entered fields on background revision changes, compares both copies, and adopts only by an explicit action without saving', async () => {
  const { update } = open(); await edit();
  current = fresh(); update(current);
  await screen.findByText('Saved order changed'); expectEachMessageOnce(document.body); retained();
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('button', { name: 'Check saved order' }));
  const entered = await screen.findByRole('region', { name: 'Your entered order' });
  const saved = screen.getByRole('region', { name: 'Saved order' });
  expect(within(entered).getByText('Negotiated fictional cement')).toBeTruthy();
  expect(within(saved).getByText('Saved fictional cement')).toBeTruthy();
  expect(within(saved).getByText('6.250')).toBeTruthy();
  retained(); expect(writes).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Use saved order' }));
  expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'Saved terms from another tab');
  expect(screen.getByLabelText('Expected delivery')).toHaveProperty('value', '');
  expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '6.25');
  expect(writes).toHaveLength(0);
  await userEvent.type(screen.getByLabelText('Note for the approver (optional)'), ' reviewed');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toMatchObject({ expectedUpdatedAt: T1, expectedDate: null, lines: [expect.objectContaining({ qty: '6.25', description: 'Saved fictional cement' })] });
});

it.each(['conflict', 'network'] as const)('retains every entry and blocks blind retry after %s until a deliberate successful GET and adoption', async failure => {
  server.use(http.patch('/api/purchase-orders/:id', async ({ request, params }) => {
    writes.push({ id: String(params.id), body: await request.json() as Record<string, unknown> });
    current = fresh();
    return failure === 'conflict' ? HttpResponse.json({ code: 'PO_DRAFT_CHANGED', message: 'Draft changed.' }, { status: 409 }) : new HttpResponse(null, { status: 503 });
  }));
  open(); await edit();
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByRole('button', { name: 'Check saved order' }); retained();
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(reads).toHaveLength(0); expect(writes[0]?.body.expectedUpdatedAt).toBe(T0);
  readFails = true;
  await userEvent.click(screen.getByRole('button', { name: 'Check saved order' }));
  await screen.findByText('Could not check the saved order'); expectEachMessageOnce(document.body); retained();
  expect(screen.queryByRole('button', { name: 'Use saved order' })).toBeNull();
  readFails = false;
  await userEvent.click(screen.getByRole('button', { name: 'Check saved order' }));
  await screen.findByRole('button', { name: 'Use saved order' }); retained();
  expect(writes).toHaveLength(1);
});

it('keeps entries and blocks saving while the explicit saved-order GET is delayed', async () => {
  const { update } = open(); await edit();
  current = fresh(); update(current);
  await screen.findByText('Saved order changed'); expectEachMessageOnce(document.body);
  let resolve!: (value: Response) => void;
  server.use(http.get('/api/purchase-orders/:id', () => new Promise<Response>(done => { resolve = done; })));
  await userEvent.click(screen.getByRole('button', { name: 'Check saved order' }));
  await screen.findByText('Checking saved order…'); retained();
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(0);
  await act(async () => resolve(HttpResponse.json(current)));
  await screen.findByRole('button', { name: 'Use saved order' }); retained();
});

it.each(['background', 'patch'] as const)('keeps entered data when the order is submitted through %s and never offers to overwrite it', async stage => {
  const { update } = open(); await edit();
  if (stage === 'background') { current = { ...current, status: 'submitted', updatedAt: T1 }; update(current); }
  else {
    server.use(http.patch('/api/purchase-orders/:id', async ({ request, params }) => { writes.push({ id: String(params.id), body: await request.json() as Record<string, unknown> }); current = { ...current, status: 'submitted', updatedAt: T1 }; return HttpResponse.json({ code: 'NOT_EDITABLE', message: 'Only drafts can be edited.' }, { status: 409 }); }));
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  }
  await screen.findByRole('button', { name: 'Check saved order' }); retained();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved order' }));
  await screen.findByText('Order is no longer a draft'); expectEachMessageOnce(document.body); retained();
  expect(screen.queryByRole('button', { name: 'Use saved order' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(stage === 'background' ? 0 : 1);
});

it('pins the original ID and version when the source prop switches to another order', async () => {
  const { update } = open(); await edit();
  update({ ...current, id: newId(), updatedAt: T1 });
  await screen.findByText('Saved order changed'); expectEachMessageOnce(document.body); retained();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved order' }));
  await screen.findByRole('region', { name: 'Saved order' });
  expect(screen.queryByRole('button', { name: 'Use saved order' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(reads).toEqual([id]); expect(writes).toHaveLength(0);
});

it.each(['wrong id', 'missing timestamp'] as const)('refuses to adopt a saved response with %s', async malformed => {
  const { update } = open(); await edit(); current = fresh(); update(current);
  server.use(http.get('/api/purchase-orders/:id', () => HttpResponse.json(malformed === 'wrong id' ? { ...current, id: newId() } : { ...current, updatedAt: null })));
  await screen.findByRole('button', { name: 'Check saved order' });
  await userEvent.click(screen.getByRole('button', { name: 'Check saved order' }));
  await screen.findByText('Could not check the saved order'); expectEachMessageOnce(document.body); retained();
  expect(screen.queryByRole('button', { name: 'Use saved order' })).toBeNull();
  expect(writes).toHaveLength(0);
});

it('retains an already open routed editor through a transient background detail failure', async () => {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/purchase-orders/' + id] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit draft' })); await edit();
  readFails = true;
  await act(async () => { await qc.refetchQueries({ queryKey: poKey(id) }); });
  await screen.findByText('Could not refresh this purchase order'); expectEachMessageOnce(document.body); retained();
  expect(writes).toHaveLength(0);
});


it.each([401, 403, 404])('hides inaccessible order entries and every write path after explicit GET returns %s', async status => {
  const { update } = open(); await edit(); current = fresh(); update(current);
  server.use(
    http.get('/api/purchase-orders/:id', () => HttpResponse.json({ code: 'NO_ACCESS', message: 'Order is unavailable.' }, { status })),
    http.post('/api/auth/refresh', () => HttpResponse.json({ code: 'NO_SESSION' }, { status: 401 })),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved order' }));
  await waitFor(() => expect(screen.queryByLabelText('Line 1 quantity')).toBeNull());
  expect(screen.queryByRole('region', { name: 'Your entered order' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Saved order' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Use saved order' })).toBeNull();
  expect(writes).toHaveLength(0);
});

it('does not adopt a slow checked copy after another background revision arrives', async () => {
  const { update } = open(); await edit(); current = fresh(); update(current);
  let resolve!: (value: Response) => void;
  const older = current;
  server.use(http.get('/api/purchase-orders/:id', () => new Promise<Response>(done => { resolve = done; })));
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved order' }));
  await screen.findByText('Checking saved order…');
  current = { ...current, updatedAt: '2026-12-13T00:00:02.000Z' }; update(current);
  await act(async () => resolve(HttpResponse.json(older)));
  await screen.findByRole('region', { name: 'Saved order' }); retained();
  expect(screen.queryByRole('button', { name: 'Use saved order' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(0);
});

it('can retry an interrupted save without losing a single entry if the saved order is unchanged', async () => {
  server.use(http.patch('/api/purchase-orders/:id', async ({ request }) => {
    writes.push({ id, body: await request.json() as Record<string, unknown> });
    return writes.length === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json({ ...current, updatedAt: T1 });
  }));
  const { onSaved } = open();
  await edit();
  const save = screen.getByRole('button', { name: 'Save draft' });
  await userEvent.click(save);
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved order' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Keep my changes' }));
  retained();
  expect(writes).toHaveLength(1);
  expect(save).toHaveProperty('disabled', false);
  await userEvent.click(save);
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});

it('never offers an earlier server revision for adoption after observing a more recent change', async () => {
  const { update } = open();
  await edit();
  const newer = fresh();
  update(newer);
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved order' }));
  await screen.findByText('Could not check the saved order'); expectEachMessageOnce(document.body);
  retained();
  expect(screen.queryByRole('button', { name: 'Use saved order' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Keep my changes' })).toBeNull();
  expect(writes).toHaveLength(0);
});
