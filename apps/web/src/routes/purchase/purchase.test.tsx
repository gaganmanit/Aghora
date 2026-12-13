import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { makeRouter } from '../../router';
import { shiftDays, todayIst } from '../../workflow';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, renderWithQuery, testQueryClient } from '../../test-utils';
import type { Account } from '../masters/types';
import { BillForm } from '../bills/BillForm';
import { MatchPanel } from '../bills/MatchPanel';
import type { BillMatch } from '../bills/types';
import { GrnForm } from './GrnForm';
import { IndentForm } from './IndentForm';
import { PoForm, preferredVendor } from './PoForm';
import { indentKey } from './types';
import type { GrnDetail, IndentDetail, Item, PoDetail, PoSummary, VendorItem, VendorRow } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const DEFAULT_USER = user('owner');

function item(code: string, name: string, uom: string, gstBps = 1800): Item {
  return { id: newId(), code, name, category: 'material', uom, hsnSac: '2523', gstBps, reorderLevel: null, active: true, createdAt: NOW };
}
const CEMENT = item('CEM-OPC53', 'Cement OPC 53', 'bag');
const TMT = item('STL-TMT12', 'TMT bar 12 mm', 'kg');
const ITEMS = [CEMENT, TMT];

function vendor(name: string, extra: Partial<VendorRow> = {}): VendorRow {
  return {
    id: newId(), name, tradeName: null, gstin: '23ABCDE1234F1Z5', pan: null, stateCode: '23', phone: null, address: null, creditDays: 30,
    verificationStatus: 'verified', verifiedAt: NOW, active: true, itemCount: 0, openOrders: 0, openValuePaise: 0, ...extra,
  };
}
const SHREE = vendor('Shree Cement');
const BHOPAL = vendor('Bhopal Steel');

function rate(v: VendorRow, it: Item, ratePaise: number, preferredRank = 1): VendorItem {
  return {
    id: newId(), vendorId: v.id, vendorName: v.name, verificationStatus: v.verificationStatus, itemId: it.id, itemCode: it.code, itemName: it.name,
    uom: it.uom, category: it.category, ratePaise, gstBps: it.gstBps, preferredRank, validFrom: '2026-11-01', active: true,
  };
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(DEFAULT_USER)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/items', () => HttpResponse.json(ITEMS)),
    http.get('/api/vendors', () => HttpResponse.json([SHREE, BHOPAL])),
  );
});

describe('Indent form', () => {
  it('will not send an indent without an item and a quantity', async () => {
    const posted = vi.fn();
    server.use(http.post('/api/indents', () => { posted(); return HttpResponse.json({}, { status: 201 }); }));
    renderWithQuery(<IndentForm onSaved={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Submit' }));
    expect(screen.getByText('Choose the item')).toBeTruthy();
    expect(screen.getByText('Enter how much is needed')).toBeTruthy();
    expect(posted).not.toHaveBeenCalled();
  });

  it('saves the indent and sends it for approval, and a retry after a failed submit reuses the draft', async () => {
    const id = newId();
    const bodies: unknown[] = [];
    let creates = 0;
    let submits = 0;
    server.use(
      http.post('/api/indents', async ({ request }) => {
        creates += 1;
        const body = await request.json() as Record<string, unknown>;
        bodies.push(body);
        return HttpResponse.json({ id, requestId: body.requestId, createdBy: DEFAULT_USER.id, updatedAt: NOW, docNo: null, status: 'draft', lines: [] }, { status: 201 });
      }),
      http.patch(`/api/indents/${id}`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ id, createdBy: DEFAULT_USER.id, updatedAt: NOW, docNo: null, status: 'draft', lines: [] });
      }),
      http.post(`/api/indents/${id}/submit`, () => {
        submits += 1;
        if (submits === 1) return HttpResponse.json({ error: { code: 'BOOM', message: 'Network hiccup' } }, { status: 500 });
        return HttpResponse.json({ id, createdBy: DEFAULT_USER.id, updatedAt: NOW, docNo: 'IND/26-27/00001', status: 'submitted', lines: [] });
      }),
    );
    const onSaved = vi.fn();
    renderWithQuery(<IndentForm onSaved={onSaved} />);
    await userEvent.selectOptions(await screen.findByLabelText('Item 1'), CEMENT.id);
    await userEvent.type(screen.getByLabelText('Item 1 quantity'), ' 120 ');
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    await userEvent.selectOptions(screen.getByLabelText('Item 2'), TMT.id);
    await userEvent.type(screen.getByLabelText('Item 2 quantity'), '1500.5');

    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(submits).toBe(1));
    expect(onSaved).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ status: 'submitted' })));

    expect(creates).toBe(1);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual({
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      expectedOperatorId: DEFAULT_USER.id,
      projectId: PROJECT.id,
      requiredBy: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      note: null,
      lines: [
        { itemId: CEMENT.id, qty: '120', note: null },
        { itemId: TMT.id, qty: '1500.5', note: null },
      ],
    });
  });
});

function poDetail(extra: Partial<PoDetail> = {}): PoDetail {
  const id = newId();
  return {
    id, docNo: 'PO/26-27/00001', vendorId: SHREE.id, vendorName: SHREE.name, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
    poDate: '2026-12-06', expectedDate: '2026-12-09', placeOfSupply: '23', interState: false, terms: null, notes: null, status: 'posted', receiptStatus: 'open',
    shortCloseReason: null, issuedAt: NOW, createdAt: NOW, updatedAt: NOW, createdBy: null, createdByName: null,
    vendor: { name: SHREE.name, tradeName: null, phone: null },
    site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
    lines: [
      { id: newId(), lineNo: 1, itemId: CEMENT.id, itemCode: CEMENT.code, description: 'Cement OPC 53', hsnSac: '2523', unit: 'bag', qty: '200', gstBps: 1800, receivedQty: '0', rejectedQty: '0', indentLineId: null, indentId: null, indentNo: null },
      { id: newId(), lineNo: 2, itemId: TMT.id, itemCode: TMT.code, description: 'TMT bar 12 mm', hsnSac: '7214', unit: 'kg', qty: '1500', gstBps: 1800, receivedQty: '0', rejectedQty: '0', indentLineId: null, indentId: null, indentNo: null },
    ],
    receipts: [],
    history: [],
    ...extra,
  } as PoDetail;
}

describe('Delivery (GRN) form', () => {
  it('needs a reason for a rejection and sends only the lines that came', async () => {
    const po = poDetail();
    let posted: Record<string, unknown> | undefined;
    const grnId = newId();
    server.use(
      http.get('/api/purchase-orders', () => HttpResponse.json([po])),
      http.get(`/api/purchase-orders/${po.id}`, () => HttpResponse.json(po)),
      http.post('/api/grns', async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: grnId, status: 'draft', lines: [] }, { status: 201 });
      }),
      http.post(`/api/grns/${grnId}/submit`, () => HttpResponse.json({ id: grnId, docNo: 'GRN/26-27/00001', status: 'posted', lines: [] })),
    );
    const onDone = vi.fn();
    renderWithQuery(<GrnForm poId={po.id} onDone={onDone} />);
    await userEvent.type(await screen.findByLabelText('Cement OPC 53 received now'), '82');
    await userEvent.click(screen.getAllByRole('button', { name: 'Some of it rejected?' })[0]!);
    await userEvent.type(screen.getByLabelText('Rejected (bag)'), '2');

    await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
    expect(await screen.findByText('Say why')).toBeTruthy();
    expect(posted).toBeUndefined();

    await userEvent.type(screen.getByLabelText('Why?'), 'Torn bags');
    await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ status: 'posted' })));
    expect(posted).toEqual({
      purchaseOrderId: po.id,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      grnDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      challanNo: null,
      vehicleNo: null,
      notes: null,
      lines: [{ poLineId: po.lines[0]!.id, receivedQty: '82', rejectedQty: '2', rejectReason: 'Torn bags' }],
    });
  });

  it('does not record an empty delivery', async () => {
    const po = poDetail();
    const posted = vi.fn();
    server.use(
      http.get('/api/purchase-orders', () => HttpResponse.json([po])),
      http.get(`/api/purchase-orders/${po.id}`, () => HttpResponse.json(po)),
      http.post('/api/grns', () => { posted(); return HttpResponse.json({}, { status: 201 }); }),
    );
    renderWithQuery(<GrnForm poId={po.id} onDone={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Record delivery' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Enter the quantity received of at least one item.');
    expect(posted).not.toHaveBeenCalled();
  });
});

describe('Purchase order form', () => {
  it('picks the vendor preferred for most items', () => {
    const rates = [rate(SHREE, CEMENT, 38000, 1), rate(BHOPAL, CEMENT, 39000, 2), rate(BHOPAL, TMT, 5950, 1)];
    // One preferred item each: the tie goes to the vendor who has rates for more of them.
    expect(preferredVendor([CEMENT.id, TMT.id], rates)).toBe(BHOPAL.id);
    expect(preferredVendor([CEMENT.id], rates)).toBe(SHREE.id);
    expect(preferredVendor([newId()], rates)).toBeNull();
  });

  it('starts from what is left to order on an approved indent, at the agreed rates', async () => {
    const indent = {
      id: newId(), docNo: 'IND/26-27/00002', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, requiredBy: '2026-12-18',
      note: null, status: 'posted', createdAt: NOW, updatedAt: NOW, orderStatus: 'partly_ordered', orders: [], history: [],
      lines: [
        { id: newId(), lineNo: 1, itemId: CEMENT.id, itemCode: CEMENT.code, itemName: CEMENT.name, uom: 'bag', qty: '200', note: null, orderedQty: '200' },
        { id: newId(), lineNo: 2, itemId: TMT.id, itemCode: TMT.code, itemName: TMT.name, uom: 'kg', qty: '1500', note: null, orderedQty: '500' },
      ],
    } as unknown as IndentDetail;
    let posted: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/vendor-items', () => HttpResponse.json([rate(SHREE, CEMENT, 38000), rate(BHOPAL, TMT, 5950)])),
      http.get(`/api/indents/${indent.id}`, () => HttpResponse.json(indent)),
      http.post('/api/purchase-orders', async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: newId(), lines: [] }, { status: 201 });
      }),
    );
    const onSaved = vi.fn();
    renderWithQuery(<PoForm indentId={indent.id} onSaved={onSaved} />);
    expect(await screen.findByText('From indent IND/26-27/00002')).toBeTruthy();
    // Cement is fully ordered; only the 1,000 kg of TMT left, from the vendor with its rate.
    expect((screen.getByLabelText('Vendor') as HTMLSelectElement).value).toBe(BHOPAL.id);
    expect((screen.getByLabelText('Line 1 item') as HTMLSelectElement).value).toBe(TMT.id);
    expect((screen.getByLabelText('Line 1 quantity') as HTMLInputElement).value).toBe('1000');
    expect(screen.queryByLabelText('Line 2 item')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(posted).toMatchObject({
      vendorId: BHOPAL.id,
      projectId: PROJECT.id,
      lines: [{ itemId: TMT.id, qty: '1000', ratePaise: 5950, gstBps: 1800, indentLineId: indent.lines[1]!.id }],
    });
  });

  it('refuses to start an order from an indent that is not approved', async () => {
    const indent = { id: newId(), docNo: 'IND/26-27/00004', projectId: PROJECT.id, status: 'submitted', lines: [], orders: [], history: [] };
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.get('/api/vendor-items', () => HttpResponse.json([])),
      http.get(`/api/indents/${indent.id}`, () => HttpResponse.json(indent)),
    );
    renderApp(`/purchase-orders/new?indentId=${indent.id}`);
    expect(await screen.findByText('Indent IND/26-27/00004 is not approved yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  });
});

describe('Delivery detail', () => {
  function postedGrn(): GrnDetail {
    return {
      id: newId(), docNo: 'GRN/26-27/00009', purchaseOrderId: newId(), poNo: 'PO/26-27/00003', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
      vendorId: PARTIES.vendor.id, vendorName: 'Shree Cement', grnDate: '2026-12-06', challanNo: 'CH-9', vehicleNo: null, acceptedValuePaise: 3420000, status: 'posted',
      createdBy: newId(), createdAt: NOW, notes: null, journalEntryId: newId(), postedAt: NOW, updatedAt: NOW, attachments: [], history: [],
      lines: [{ lineNo: 1, poLineId: newId(), itemId: CEMENT.id, itemCode: CEMENT.code, description: 'Cement OPC 53', unit: 'bag', orderedQty: '100', previouslyAcceptedQty: '0', receivedQty: '90', rejectedQty: '0', rejectReason: null, acceptedQty: '90', ratePaise: 38000, valuePaise: 3420000 }],
    };
  }

  it('lets only the draft author repair an old future delivery and requires separate posting', async () => {
    const actor = user('owner');
    const future = shiftDays(todayIst(), 2);
    const g = { ...postedGrn(), grnDate: future, docNo: null, status: 'draft', postedAt: null, journalEntryId: null, createdBy: actor.id };
    const writes: unknown[] = [];
    server.use(
      http.get('/api/me', () => HttpResponse.json(actor)),
      http.get('/api/grns/' + g.id, () => HttpResponse.json(g)),
      http.patch('/api/grns/' + g.id, async ({ request }) => {
        expect(request.headers.get('if-match')).toBe(JSON.stringify(g.updatedAt));
        writes.push(await request.json()); g.grnDate = todayIst();
        g.updatedAt = '2026-12-13T02:11:30.123Z';
        return HttpResponse.json(g);
      }),
      http.post('/api/grns/' + g.id + '/submit', async ({ request }) => {
        expect(request.headers.get('if-match')).toBe(JSON.stringify(g.updatedAt));
        writes.push(await request.json()); return HttpResponse.json({ ...g, status: 'posted' });
      }),
    );
    renderApp('/deliveries/' + g.id);
    const post = await screen.findByRole('button', { name: 'Record delivery' });
    expect(post).toHaveProperty('disabled', true);
    const date = screen.getByLabelText('Actual date received');
    expect(date).toHaveProperty('value', '');
    fireEvent.change(date, { target: { value: todayIst() } });
    await userEvent.click(screen.getByRole('button', { name: 'Save corrected date' }));
    await waitFor(() => expect(post).toHaveProperty('disabled', false));
    expect(writes).toEqual([{ expectedGrnDate: future, grnDate: todayIst() }]);
    await userEvent.click(post);
    await waitFor(() => expect(writes[1]).toEqual({ expectedGrnDate: todayIst() }));
  });

  it.each(['changed date', 'lost reply'])('checks a %s before another delivery submission, without posting in the background', async problem => {
    const g = { ...postedGrn(), grnDate: shiftDays(todayIst(), -1), docNo: null, status: 'draft', postedAt: null, journalEntryId: null };
    const writes: unknown[] = [];
    let posted = false;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/grns/' + g.id, () => HttpResponse.json(posted ? { ...g, status: 'posted' } : g)),
      http.post('/api/grns/' + g.id + '/submit', async ({ request }) => {
        writes.push(await request.json());
        if (problem === 'lost reply') { posted = true; return HttpResponse.error(); }
        if (writes.length > 1) return HttpResponse.json({ ...g, status: 'posted' });
        g.grnDate = todayIst();
        return HttpResponse.json({ code: 'GRN_DATE_CHANGED', message: 'Review the updated date.' }, { status: 409 });
      }),
    );
    renderApp('/deliveries/' + g.id);
    const button = () => screen.queryByRole('button', { name: 'Record delivery' });
    await userEvent.click(await screen.findByRole('button', { name: 'Record delivery' }));
    const check = await screen.findByRole('button', { name: 'Check saved delivery' });
    expect(button()).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Discard' })).toHaveProperty('disabled', true);
    await userEvent.click(check);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Check saved delivery' })).toBeNull());
    expect(writes).toEqual([{ expectedGrnDate: shiftDays(todayIst(), -1) }]);
    if (posted) await waitFor(() => expect(button()).toBeNull());
    else {
      await waitFor(() => expect(button()).toHaveProperty('disabled', false));
      await userEvent.click(button()!);
      await waitFor(() => expect(writes[1]).toEqual({ expectedGrnDate: todayIst() }));
    }
  });

  it('keeps a future delivery read-only for another operator until its creator corrects the date', async () => {
    const g = { ...postedGrn(), grnDate: shiftDays(todayIst(), 1), docNo: null, status: 'draft' };
    server.use(http.get('/api/me', () => HttpResponse.json(user('owner'))), http.get('/api/grns/' + g.id, () => HttpResponse.json(g)));
    renderApp('/deliveries/' + g.id);
    expect(await screen.findByRole('button', { name: 'Record delivery' })).toHaveProperty('disabled', true);
    expect(screen.queryByLabelText('Actual date received')).toBeNull();
    expect(await screen.findByText(/draft creator/i)).toBeTruthy();
  });

  it('lets the owner cancel a posted delivery with a reason', async () => {
    const g = postedGrn();
    const queryClient = testQueryClient();
    const retainedKeys = [indentKey('retained-grn'), ['dashboard', 'summary'], ['analytics', 'forecast']];
    for (const key of retainedKeys) queryClient.setQueryData(key, { previouslyOpened: true });
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get(`/api/grns/${g.id}`, () => HttpResponse.json(g)),
      http.post(`/api/grns/${g.id}/cancel`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...g, status: 'cancelled' });
      }),
    );
    const router = makeRouter(queryClient, createMemoryHistory({ initialEntries: [`/deliveries/${g.id}`] }));
    render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel delivery' }));
    await userEvent.type(screen.getByLabelText('Reason'), '90 keyed for 9');
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel delivery' }));
    await waitFor(() => expect(body).toEqual({ reason: '90 keyed for 9' }));
    await waitFor(() => { for (const key of retainedKeys) expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true); });
  });

  it('offers no cancel to a manager', async () => {
    const g = postedGrn();
    server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))), http.get(`/api/grns/${g.id}`, () => HttpResponse.json(g)));
    renderApp(`/deliveries/${g.id}`);
    expect(await screen.findByText('Delivery GRN/26-27/00009')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel delivery' })).toBeNull();
  });
});

describe('Bill against a purchase order', () => {
  it('fills the lines from what was received and not billed, booked to goods received not billed', async () => {
    const grni: Account = { ...ACCOUNTS.creditors, id: newId(), code: '2170', systemKey: '2170', name: 'Goods Received Not Billed', controlPartyType: null };
    const poId = newId();
    const poLineId = newId();
    const order = { id: poId, docNo: 'PO/26-27/00001', vendorId: PARTIES.vendor.id, projectId: PROJECT.id, projectCode: PROJECT.code, placeOfSupply: '23', totalPaise: 8968000, status: 'posted', receiptStatus: 'partial' } as unknown as PoSummary;
    let posted: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/accounts', () => HttpResponse.json([...Object.values(ACCOUNTS), grni])),
      http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
      http.get('/api/purchase-orders', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('vendorId') === PARTIES.vendor.id ? [order] : [])),
      http.get(`/api/purchase-orders/${poId}/billable`, () =>
        HttpResponse.json({
          purchaseOrderId: poId, docNo: order.docNo, vendorId: PARTIES.vendor.id, projectId: PROJECT.id, status: 'posted',
          lines: [{ poLineId, itemId: CEMENT.id, description: 'Cement OPC 53', hsnSac: '2523', unit: 'bag', ratePaise: 38000, gstBps: 1800, orderedQty: '200', receivedQty: '195', billedQty: '115', billableQty: '80' }],
        }),
      ),
      http.post('/api/purchase-bills', async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: newId(), lines: [] }, { status: 201 });
      }),
    );
    const onSaved = vi.fn();
    renderWithQuery(<BillForm onSaved={onSaved} />);
    await userEvent.selectOptions(await screen.findByLabelText('Supplier'), PARTIES.vendor.id);
    await userEvent.selectOptions(await screen.findByLabelText('Against purchase order'), poId);
    expect(await screen.findByText(/1 line filled with what was received and not yet billed/)).toBeTruthy();
    expect((screen.getByLabelText('Line 1 quantity') as HTMLInputElement).value).toBe('80');
    expect((screen.getByLabelText('Line 1 description') as HTMLInputElement).value).toBe('Cement OPC 53');
    await userEvent.type(screen.getByLabelText('Bill number'), 'SCT/0471');

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(posted).toMatchObject({
      purchaseOrderId: poId,
      partyId: PARTIES.vendor.id,
      projectId: PROJECT.id,
      lines: [{ accountId: grni.id, qty: '80', ratePaise: 38000, gstBps: 1800, poLineId }],
    });
  });

  it('warns of deliveries not billed yet when a vendor bill skips the order, and sends the reason given', async () => {
    const poId = newId();
    const order = { id: poId, docNo: 'PO/26-27/00007', vendorId: PARTIES.vendor.id, projectId: PROJECT.id, projectCode: PROJECT.code, placeOfSupply: '23', totalPaise: 3800000, status: 'posted', receiptStatus: 'received' } as unknown as PoSummary;
    const bodies: Array<Record<string, unknown>> = [];
    server.use(
      http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
      http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
      http.get('/api/purchase-orders', () => HttpResponse.json([order])),
      http.get('/api/purchase-bills/open-grns', ({ request }) => {
        const q = new URL(request.url).searchParams;
        return HttpResponse.json(q.get('partyId') === PARTIES.vendor.id && q.get('projectId') === PROJECT.id ? [{ purchaseOrderId: poId, poNo: order.docNo, projectId: PROJECT.id, valuePaise: 3800000 }] : []);
      }),
      http.post('/api/purchase-bills', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        if (!body.openGrnNote) {
          return HttpResponse.json({ code: 'OPEN_GRNS_UNBILLED', message: 'Shree Cement has goods received and not billed on this project' }, { status: 422 });
        }
        return HttpResponse.json({ id: newId(), lines: [] }, { status: 201 });
      }),
    );
    const onSaved = vi.fn();
    renderWithQuery(<BillForm onSaved={onSaved} />);
    await userEvent.selectOptions(await screen.findByLabelText('Supplier'), PARTIES.vendor.id);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Project' }), PROJECT.id);
    expect(await screen.findByText(/has deliveries on this project that are not billed yet/)).toBeTruthy();
    expect(screen.getByText(/PO\/26-27\/00007 · ₹38,000.00 received, not billed/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bill against PO/26-27/00007' })).toBeTruthy();

    await userEvent.type(screen.getByLabelText('Bill number'), 'SC/88');
    await userEvent.type(screen.getByLabelText('Line 1 description'), 'Unloading');
    await userEvent.selectOptions(screen.getByLabelText('Line 1 account'), ACCOUNTS.materials.id);
    await userEvent.type(screen.getByLabelText('Line 1 quantity'), '1');
    await userEvent.type(screen.getByLabelText('Line 1 unit'), 'job');
    await userEvent.type(screen.getByLabelText('Line 1 rate'), '1500');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Shree Cement has goods received and not billed on this project')).toBeTruthy();

    await userEvent.type(screen.getByLabelText('Why these lines are not billed against the order'), 'Unloading charged separately');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(bodies.at(-1)).toMatchObject({ openGrnNote: 'Unloading charged separately', purchaseOrderId: null });
  });

  it('shows a rate mismatch line by line', () => {
    const match: BillMatch = {
      purchaseOrderId: newId(), poNo: 'PO/26-27/00001', tolerancePct: 1, status: 'rate_mismatch', unlinkedLines: 0,
      lines: [{ lineNo: 1, poLineId: newId(), description: 'Cement OPC 53', unit: 'bag', orderedQty: '200', receivedQty: '195', billQty: '115', billedTotalQty: '115', poRatePaise: 38000, billRatePaise: 39500, poGstBps: 1800, billGstBps: 1800, status: 'rate_mismatch', qtyOk: true, rateOk: false }],
    };
    render(<MatchPanel match={match} />);
    const table = screen.getByRole('table', { name: '3-way match' });
    expect(within(table).getByText('₹380.00')).toBeTruthy();
    expect(within(table).getByText('₹395.00')).toBeTruthy();
    expect(screen.getAllByText('Rate mismatch')).toHaveLength(2);
    expect(screen.getByText(/Approving needs a reason/)).toBeTruthy();
  });
});


describe('Procurement recovery and cached commitments', () => {
  function cached(queryClient = testQueryClient()) {
    const keys = [indentKey('retained'), ['docs', 'indent'], ['dashboard', 'summary'], ['analytics', 'forecast'], ['vendors']];
    for (const key of keys) queryClient.setQueryData(key, { previouslyOpened: true });
    return { queryClient, keys };
  }
  it('refreshes previously opened indents and commitments after short-closing an order', async () => {
    const { queryClient, keys } = cached();
    let po = poDetail({ receiptStatus: 'partial' });
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/approvals/inbox', () => HttpResponse.json([])),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/purchase-orders/' + po.id, () => HttpResponse.json(po)),
      http.post('/api/purchase-orders/' + po.id + '/short-close', () => {
        po = { ...po, receiptStatus: 'short_closed', shortCloseReason: 'Finish with another vendor' };
        return HttpResponse.json(po);
      }),
    );
    const router = makeRouter(queryClient, createMemoryHistory({ initialEntries: ['/purchase-orders/' + po.id] }));
    render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
    await userEvent.click(await screen.findByRole('button', { name: 'Short-close' }));
    const dialog = await screen.findByRole('dialog', { name: 'Short-close this order?' });
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Finish with another vendor');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Short-close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    for (const key of keys) expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
  });

  it.each(['posted', 'submitted', 'allocated'] as const)('waits for the current %s indent before prefilling exact quantities and keeps later edits', async initialStatus => {
    const qc = testQueryClient();
    const id = newId();
    const line = { id: newId(), lineNo: 1, itemId: CEMENT.id, itemCode: CEMENT.code, itemName: CEMENT.name, uom: 'bag', qty: '99999999999.999', note: null, orderedQty: '99999999999.998' };
    let current: IndentDetail = { id, docNo: 'IND/26-27/00003', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, requiredBy: '2026-12-18', note: null, status: initialStatus === 'submitted' ? 'submitted' : 'posted', createdBy: newId(), createdAt: NOW, updatedAt: NOW, orderStatus: initialStatus === 'allocated' ? 'ordered' : 'partial', orders: [], history: [], lines: [{ ...line, orderedQty: initialStatus === 'allocated' ? line.qty : line.orderedQty }] };
    qc.setQueryDefaults(['doc', 'indent'], { staleTime: Infinity });
    qc.setQueryData(indentKey(id), { ...current, lines: [{ ...line, orderedQty: '99999999999.999' }], orderStatus: 'ordered' });
    let reads = 0;
    server.use(
      http.get('/api/vendor-items', () => HttpResponse.json([rate(SHREE, CEMENT, 38000)])),
      http.get('/api/indents/' + id, () => { reads++; return HttpResponse.json(current); }),
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/approvals/inbox', () => HttpResponse.json([])),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    );
    const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/purchase-orders/new?indentId=' + id] }));
    render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
    if (initialStatus === 'submitted') {
      await screen.findByText('Indent IND/26-27/00003 is not approved yet');
      current = { ...current, status: 'posted' };
      await qc.refetchQueries({ queryKey: indentKey(id) });
    } else if (initialStatus === 'allocated') {
      await screen.findByText('Nothing remains to order on this indent');
      expect(screen.queryByLabelText('Line 1 quantity')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
      current = { ...current, orderStatus: 'partial', lines: [line] };
      await qc.refetchQueries({ queryKey: indentKey(id) });
    }
    const qty = await screen.findByLabelText('Line 1 quantity');
    expect(qty).toHaveProperty('value', '0.001');
    expect(reads).toBe(initialStatus === 'posted' ? 1 : 2);
    await userEvent.clear(qty);
    await userEvent.type(qty, '0.002');
    current = { ...current, lines: [{ ...line, orderedQty: '99999999999.997' }] };
    await qc.invalidateQueries({ queryKey: indentKey(id) });
    expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '0.002');
    server.use(http.get('/api/indents/' + id, () => new HttpResponse(null, { status: 503 })));
    await qc.refetchQueries({ queryKey: indentKey(id) });
    expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '0.002');
    server.use(http.get('/api/indents/' + id, () => HttpResponse.json({ ...current, status: 'cancelled', orderStatus: 'ordered' })));
    await qc.refetchQueries({ queryKey: indentKey(id) });
    expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '0.002');
  });
});


describe('Competing indent allocation review', () => {
  it.each(['delayed check', 'failed check', 'withdrawn indent', 'fully allocated', 'withdrawn after review', 'master refresh failure'] as const)('keeps the entered order through a %s and confirms a fresh allocation only on request', async scenario => {
    const id = newId(), lineId = newId(), existingId = newId();
    const owner = user('owner');
    const source: IndentDetail = {
      id, docNo: 'IND/26-27/00007', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
      requiredBy: '2026-12-18', note: null, status: 'posted', createdBy: owner.id, createdAt: NOW, updatedAt: NOW,
      orderStatus: 'partial', orders: [], history: [],
      lines: [{ id: lineId, lineNo: 1, itemId: CEMENT.id, itemCode: CEMENT.code, itemName: CEMENT.name, uom: 'bag', qty: '100.000', orderedQty: '40.000', note: null }],
    };
    const updated: IndentDetail = {
      ...source,
      status: scenario === 'withdrawn indent' ? 'cancelled' : 'posted',
      orderStatus: scenario === 'fully allocated' ? 'ordered' : 'partial',
      orders: [
        { id: existingId, docNo: 'PO/26-27/00123', status: 'posted', receiptStatus: 'open', poDate: '2026-12-13' },
        { id: newId(), docNo: null, status: 'submitted', receiptStatus: 'open', poDate: '2026-12-13' },
        { id: newId(), docNo: null, status: 'cancelled', receiptStatus: 'open', poDate: '2026-12-13' },
      ],
      lines: [{ ...source.lines[0]!, orderedQty: scenario === 'fully allocated' ? '100.000' : '70.000' }],
    };
    let reads = 0;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const sent: Record<string, unknown>[] = [];
    const made = poDetail({ status: 'draft', docNo: null, createdBy: owner.id });
    let failCheck = scenario === 'failed check';
    server.use(
      http.get('/api/me', () => HttpResponse.json(owner)),
      http.get('/api/approvals/inbox', () => HttpResponse.json([])),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/vendor-items', () => HttpResponse.json([rate(SHREE, CEMENT, 38000), rate(BHOPAL, CEMENT, 38500)])),
      http.get('/api/indents/' + id, async () => {
        reads++;
        if (reads === 1) return HttpResponse.json(source);
        if (scenario === 'delayed check') await held;
        if (failCheck) return new HttpResponse(null, { status: 503 });
        return HttpResponse.json(updated);
      }),
      http.get('/api/purchase-orders/' + made.id, () => HttpResponse.json(made)),
      http.post('/api/purchase-orders', async ({ request }) => {
        sent.push(await request.json() as Record<string, unknown>);
        if (sent.length === 1) return HttpResponse.json({ code: 'INDENT_ALLOCATION_CHANGED', message: 'The indent allocation changed.' }, { status: 409 });
        return HttpResponse.json(made, { status: 201 });
      }),
    );
    const qc = testQueryClient();
    const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/purchase-orders/new?indentId=' + id] }));
    render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
    await screen.findByLabelText('Line 1 quantity');
    await userEvent.selectOptions(screen.getByLabelText('Vendor'), BHOPAL.id);
    await userEvent.clear(screen.getByLabelText('Line 1 rate'));
    await userEvent.type(screen.getByLabelText('Line 1 rate'), '381.25');
    await userEvent.clear(screen.getByLabelText('Terms'));
    await userEvent.type(screen.getByLabelText('Terms'), 'Retain negotiated unloading terms');
    await userEvent.type(screen.getByLabelText('Note for the approver (optional)'), 'Keep entered scope');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Indent allocation changed');
    expect(sent).toHaveLength(1);
    expect((sent[0]!.lines as Record<string, unknown>[])[0]).toMatchObject({ qty: '60', expectedOrderedQty: '40.000' });
    expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '60');
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '381.25');
    expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'Retain negotiated unloading terms');
    expect(screen.getByLabelText('Note for the approver (optional)')).toHaveProperty('value', 'Keep entered scope');
    expect(screen.getByLabelText('Vendor')).toHaveProperty('value', BHOPAL.id);
    expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
    if (scenario === 'delayed check') {
      try {
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Indent allocation review' })));
        await screen.findByText('Checking current indent quantities…');
        expect(sent).toHaveLength(1);
      } finally { release(); }
    }
    if (scenario === 'failed check') {
      await screen.findByText('Could not check current indent quantities');
      failCheck = false;
      await userEvent.click(screen.getByRole('button', { name: 'Check indent quantities' }));
    }
    if (scenario === 'withdrawn indent') {
      await screen.findByText('This indent is no longer approved');
      expect(screen.queryByRole('button', { name: 'Confirm current allocation' })).toBeNull();
      expect(sent).toHaveLength(1);
      return;
    }
    const confirm = await screen.findByRole('button', { name: 'Confirm current allocation' });
    if (scenario === 'master refresh failure') {
      server.use(http.get('/api/vendor-items', () => new HttpResponse(null, { status: 503 })));
      await act(async () => { await qc.refetchQueries({ queryKey: ['vendor-items'] }); });
      expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '60');
      expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '381.25');
      expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'Retain negotiated unloading terms');
      expect(screen.getByRole('button', { name: 'Confirm current allocation' })).toBeTruthy();
      expect(await screen.findByText('Could not refresh order reference data')).toBeTruthy();
      expect(sent).toHaveLength(1);
    }
    if (scenario === 'withdrawn after review') {
      qc.setQueryData(indentKey(id), { ...updated, status: 'cancelled' });
      await screen.findByText('This indent is no longer approved');
      expect(screen.queryByRole('button', { name: 'Confirm current allocation' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', true);
      expect(sent).toHaveLength(1);
      return;
    }
    expect(screen.getByText(/Entered quantity exceeds the remaining/)).toBeTruthy();
    expect(confirm).toHaveProperty('disabled', true);
    if (scenario === 'fully allocated') {
      expect(screen.getByRole('link', { name: 'PO/26-27/00123' })).toHaveProperty('href', expect.stringContaining('/purchase-orders/' + existingId));
      expect(screen.getByText('This indent is fully allocated')).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Draft purchase order' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Submitted purchase order' })).toBeTruthy();
    }
    await userEvent.click(screen.getByRole('checkbox', { name: 'I intend to order the additional quantity' }));
    await userEvent.click(confirm);
    expect(screen.queryByText('The linked indent has changed')).toBeNull();
    expect(sent).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', false);
    if (scenario === 'master refresh failure') {
      server.use(http.get('/api/vendors', () => new HttpResponse(null, { status: 503 })));
      await act(async () => { await qc.refetchQueries({ queryKey: ['vendors'] }); });
      expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '60');
      expect(screen.getByLabelText('Note for the approver (optional)')).toHaveProperty('value', 'Keep entered scope');
      expect(screen.getByLabelText('Vendor')).toHaveProperty('value', BHOPAL.id);
      expect(sent).toHaveLength(1);
      server.use(
        http.get('/api/vendors', () => HttpResponse.json([SHREE, BHOPAL])),
        http.get('/api/vendor-items', () => HttpResponse.json([rate(SHREE, CEMENT, 38000), rate(BHOPAL, CEMENT, 39000)])),
      );
      await userEvent.click(screen.getByRole('button', { name: 'Check reference data again' }));
      await waitFor(() => expect(screen.queryByText('Could not refresh order reference data')).toBeNull());
      expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '381.25');
      expect(sent).toHaveLength(1);
    }
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/purchase-orders/' + made.id));
    expect(sent).toHaveLength(2);
    const firstLine = (sent[0]!.lines as Record<string, unknown>[])[0]!;
    expect((sent[1]!.lines as Record<string, unknown>[])[0]).toEqual({ ...firstLine, expectedOrderedQty: updated.lines[0]!.orderedQty });
    expect(sent[1]).toMatchObject({ vendorId: BHOPAL.id, terms: sent[0]!.terms, notes: sent[0]!.notes });
  });
});


describe('Effective vendor rates on purchase orders', () => {
  it('ranks only active agreements effective on the order date, including the exact start day', () => {
    const future = { ...rate(SHREE, CEMENT, 40000, 1), validFrom: '2026-12-14' };
    const current = { ...rate(BHOPAL, CEMENT, 39000, 2), validFrom: '2026-12-13' };
    expect(preferredVendor([CEMENT.id], [future, current], '2026-12-13')).toBe(BHOPAL.id);
    expect(preferredVendor([CEMENT.id], [future, current], '2026-12-14')).toBe(SHREE.id);
    expect(preferredVendor([CEMENT.id], [{ ...current, active: false }], '2026-12-14')).toBeNull();
  });

  it.each(['future agreement', 'inactive vendor'] as const)('does not prefill from a %s when opening an indent', async reason => {
    const id = newId();
    const indent: IndentDetail = { id, docNo: 'IND/26-27/00009', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, requiredBy: shiftDays(todayIst(), 7), note: null, status: 'posted', createdBy: newId(), createdAt: NOW, updatedAt: NOW, orderStatus: 'none', orders: [], history: [], lines: [{ id: newId(), lineNo: 1, itemId: CEMENT.id, itemCode: CEMENT.code, itemName: CEMENT.name, uom: 'bag', qty: '100', orderedQty: '0', note: null }] };
    server.use(
      http.get('/api/indents/' + id, () => HttpResponse.json(indent)),
      http.get('/api/vendors', () => HttpResponse.json([{ ...SHREE, active: reason !== 'inactive vendor' }, BHOPAL])),
      http.get('/api/vendor-items', () => HttpResponse.json(reason === 'future agreement' ? [{ ...rate(SHREE, CEMENT, 40000), validFrom: shiftDays(todayIst(), 1) }] : [rate(SHREE, CEMENT, 38000), rate(BHOPAL, CEMENT, 39000, 2)])),
    );
    renderWithQuery(<PoForm indentId={id} onSaved={vi.fn()} />);
    const qty = await screen.findByLabelText('Line 1 quantity');
    expect(qty).toHaveProperty('value', '100');
    expect(screen.getByLabelText('Vendor')).toHaveProperty('value', reason === 'future agreement' ? '' : BHOPAL.id);
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', reason === 'future agreement' ? '' : '390.00');
  });

  it('keeps negotiated entries across date changes and applies an eligible agreement only on request', async () => {
    const today = todayIst(), tomorrow = shiftDays(today, 1);
    server.use(http.get('/api/vendor-items', () => HttpResponse.json([{ ...rate(SHREE, CEMENT, 40000), validFrom: tomorrow }])));
    renderWithQuery(<PoForm onSaved={vi.fn()} />);
    await userEvent.selectOptions(await screen.findByLabelText('Vendor'), SHREE.id);
    await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), CEMENT.id);
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '');
    expect(screen.getByText(/^Rate starts /)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Line 1 rate'), '381.25');
    await userEvent.selectOptions(screen.getByLabelText('Line 1 GST rate'), '1200');
    await userEvent.clear(screen.getByLabelText('Terms'));
    await userEvent.type(screen.getByLabelText('Terms'), 'Negotiated unloading remains included');
    await userEvent.type(screen.getByLabelText('Note for the approver (optional)'), 'Keep the agreed scope');
    await userEvent.clear(screen.getByLabelText('Order date'));
    await userEvent.type(screen.getByLabelText('Order date'), tomorrow);
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '381.25');
    expect(screen.getByLabelText('Line 1 GST rate')).toHaveProperty('value', '1200');
    expect(screen.getByText('Agreed ₹400.00 + 18% GST')).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Use agreed rate' }));
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '400.00');
    expect(screen.getByLabelText('Line 1 GST rate')).toHaveProperty('value', '1800');
    await userEvent.clear(screen.getByLabelText('Order date'));
    await userEvent.type(screen.getByLabelText('Order date'), today);
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '400.00');
    expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'Negotiated unloading remains included');
    expect(screen.getByLabelText('Note for the approver (optional)')).toHaveProperty('value', 'Keep the agreed scope');
    expect(screen.queryByRole('button', { name: 'Use agreed rate' })).toBeNull();
    expect(screen.getByText(/^Rate starts /)).toBeTruthy();
  });

  it.each([false, true])('keeps a manual supplier price %s but never carries a prior item price onto an item without an effective rate', async manual => {
    server.use(http.get('/api/vendor-items', () => HttpResponse.json([rate(SHREE, CEMENT, 38000), { ...rate(BHOPAL, TMT, 6000), validFrom: shiftDays(todayIst(), 1) }])));
    renderWithQuery(<PoForm onSaved={vi.fn()} />);
    await userEvent.selectOptions(await screen.findByLabelText('Vendor'), SHREE.id);
    await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), CEMENT.id);
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '380.00');
    if (manual) {
      await userEvent.clear(screen.getByLabelText('Line 1 rate'));
      await userEvent.type(screen.getByLabelText('Line 1 rate'), '379.50');
    }
    await userEvent.selectOptions(screen.getByLabelText('Vendor'), BHOPAL.id);
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', manual ? '379.50' : '');
    await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), TMT.id);
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '');
    expect(screen.getByText(/^Rate starts /)).toBeTruthy();
  });

  it.each(['price', 'tax'])('keeps only the negotiated %s when switching to a supplier without a current rate', async choice => {
    server.use(http.get('/api/vendor-items', () => HttpResponse.json([
      { ...rate(SHREE, CEMENT, 38500), gstBps: 500 },
      { ...rate(BHOPAL, CEMENT, 42000), validFrom: shiftDays(todayIst(), 1) },
    ])));
    renderWithQuery(<PoForm onSaved={vi.fn()} />);
    await userEvent.selectOptions(await screen.findByLabelText('Vendor'), SHREE.id);
    await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), CEMENT.id);
    const price = screen.getByLabelText('Line 1 rate');
    const tax = screen.getByLabelText('Line 1 GST rate');
    expect(price).toHaveProperty('value', '385.00');
    expect(tax).toHaveProperty('value', '500');
    if (choice === 'tax') await userEvent.selectOptions(tax, '1200');
    else {
      await userEvent.clear(price);
      await userEvent.type(price, '389.25');
    }
    await userEvent.selectOptions(screen.getByLabelText('Vendor'), BHOPAL.id);
    expect(price).toHaveProperty('value', choice === 'price' ? '389.25' : '');
    expect(tax).toHaveProperty('value', choice === 'tax' ? '1200' : String(CEMENT.gstBps));
    expect(screen.getByText('Some items have no rate for the order date')).toBeTruthy();
  });

  it('reopens a backdated draft at its saved prices and preserves them after a mapping refresh', async () => {
    const po = poDetail({ status: 'draft', poDate: shiftDays(todayIst(), -2), terms: 'Saved negotiated terms', notes: 'Saved internal note' });
    po.lines = [{ ...po.lines[0]!, ratePaise: 37000, gstBps: 1200 }];
    let mappings = [{ ...rate(SHREE, CEMENT, 40000), validFrom: todayIst() }];
    server.use(http.get('/api/vendor-items', () => HttpResponse.json(mappings)));
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><PoForm po={po} onSaved={vi.fn()} /></QueryClientProvider>);
    expect(await screen.findByLabelText('Line 1 rate')).toHaveProperty('value', '370.00');
    expect(screen.getByLabelText('Line 1 GST rate')).toHaveProperty('value', '1200');
    expect(screen.getByText(/^Rate starts /)).toBeTruthy();
    mappings = [{ ...mappings[0]!, ratePaise: 50000 }];
    await act(async () => { await qc.refetchQueries({ queryKey: ['vendor-items'] }); });
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '370.00');
    await userEvent.clear(screen.getByLabelText('Order date'));
    await userEvent.type(screen.getByLabelText('Order date'), todayIst());
    expect(await screen.findByRole('button', { name: 'Use agreed rate' })).toBeTruthy();
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '370.00');
    expect(screen.getByLabelText('Line 1 GST rate')).toHaveProperty('value', '1200');
    expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'Saved negotiated terms');
    expect(screen.getByLabelText('Note for the approver (optional)')).toHaveProperty('value', 'Saved internal note');
  });
});
