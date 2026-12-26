import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { GrnDetail, GrnSummary, Item, VendorRow } from './types';

/** Pass 9, 1.5: a delivery that came without an order, and the order made from it. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
const accountant = user('accountant');
const T0 = '2026-12-20T05:00:00.000Z';
const sand: Item = { id: newId(), code: 'FIC-SAND', name: 'Fictional river sand', category: 'material', uom: 'cum', hsnSac: null, gstBps: 500, reorderLevel: null, active: true, createdAt: T0 };
const vendor: VendorRow = { id: newId(), name: 'Fictional sand supplier', tradeName: null, gstin: null, pan: null, stateCode: '23', phone: null, address: null, creditDays: 30, verificationStatus: 'verified', verifiedAt: T0, active: true, itemCount: 0, openOrders: 0, openValuePaise: 0 };
const grnId = newId();
const waiting: GrnDetail = {
  id: grnId, docNo: null, purchaseOrderId: null, poNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
  vendorId: vendor.id, vendorName: vendor.name, grnDate: '2026-12-20', challanNo: 'FIC-CH-9', vehicleNo: null, status: 'draft', createdAt: T0, updatedAt: T0,
  createdBy: supervisor.id, createdByName: supervisor.name, createdByRole: 'supervisor', notes: null, postedAt: null, waitingForOrder: true,
  lines: [{ lineNo: 1, poLineId: null, itemId: sand.id, itemCode: sand.code, description: sand.name, unit: 'cum', orderedQty: null, previouslyAcceptedQty: null, receivedQty: '12.000', rejectedQty: '0.000', rejectReason: null, acceptedQty: '12.000' }],
  attachments: [], history: [],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/items', () => HttpResponse.json([sand])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/equipment-hires/suppliers', () => HttpResponse.json([{ id: vendor.id, name: vendor.name }])),
    http.get('/api/vendors', () => HttpResponse.json([vendor])),
    http.get('/api/vendor-items', () => HttpResponse.json([])),
    http.get(`/api/items/${sand.id}/purchase-history`, () => HttpResponse.json({ rows: [] })),
    http.get(`/api/grns/${grnId}`, () => HttpResponse.json(waiting)),
  );
});

describe('delivery without an order', () => {
  it('no rate on the supervisor\'s form', async () => {
    let sent: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.post('/api/grns', async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(waiting, { status: 201 });
      }),
    );
    const { container } = renderApp('/deliveries/without-order');
    expect(await screen.findByRole('heading', { name: 'Delivery without an order' })).toBeTruthy();
    await userEvent.selectOptions(await screen.findByLabelText('Supplier'), vendor.id);
    await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), sand.id);
    await userEvent.type(screen.getByLabelText('Line 1 quantity received'), '12');
    await userEvent.type(screen.getByLabelText('Challan no.'), 'FIC-CH-9');
    expect(screen.queryByLabelText(/rate/i)).toBeNull();
    expect(container.textContent).not.toMatch(/₹/);
    expectEachMessageOnce(container);
    await userEvent.click(screen.getByRole('button', { name: 'Save delivery' }));
    await waitFor(() => expect(sent).toBeTruthy());
    expect(sent).toMatchObject({ withoutOrder: true, projectId: PROJECT.id, vendorId: vendor.id, challanNo: 'FIC-CH-9', lines: [{ itemId: sand.id, qtyReceived: '12' }] });
    expect(JSON.stringify(sent)).not.toMatch(/rate/i);
    // Review I-4: the save carries the operator's request id.
    expect(sent).toMatchObject({ requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), expectedOperatorId: supervisor.id });
    // Lands on the saved delivery, which waits for its order and cannot be recorded yet.
    expect(await screen.findByRole('status', { name: 'Waiting for an order' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record delivery' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Make the order from this delivery' })).toBeNull();
  });

  it('Make the order opens the form filled in', async () => {
    const summary: GrnSummary = { ...waiting, itemsSummary: 'Fictional river sand', hasRejection: false, orderId: null, orderStatus: null };
    let sent: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/me', () => HttpResponse.json(accountant)),
      http.get('/api/purchase-orders', () => HttpResponse.json([])),
      http.get('/api/grns', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('waitingForOrder') === 'true' ? [summary] : [])),
      http.post('/api/purchase-orders', async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ message: 'stop here' }, { status: 503 });
      }),
    );
    renderApp('/purchase-orders');
    const card = await screen.findByRole('region', { name: 'Deliveries waiting for an order' });
    expect(within(card).getByText(vendor.name)).toBeTruthy();
    await userEvent.click(within(card).getByRole('link', { name: 'Make the order from this delivery' }));
    expect(await screen.findByRole('heading', { name: 'Order for a delivery' })).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '12'));
    expect(screen.getByLabelText('Vendor')).toHaveProperty('value', vendor.id);
    expect(screen.getByLabelText('Deliver to site')).toHaveProperty('value', PROJECT.id);
    expect(screen.getByLabelText('Order date')).toHaveProperty('value', '2026-12-20');
    await userEvent.type(screen.getByLabelText('Line 1 rate'), '1800');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).toBeTruthy());
    expect(sent).toMatchObject({ fromGrnId: grnId, vendorId: vendor.id, projectId: PROJECT.id, poDate: '2026-12-20', lines: [{ itemId: sand.id, qty: '12', ratePaise: 180_000 }] });
  });

  it('the waiting delivery offers the office the order', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(accountant)));
    const { container } = renderApp(`/deliveries/${grnId}`);
    const status = await screen.findByRole('status', { name: 'Waiting for an order' });
    expect(within(status).getByRole('link', { name: 'Make the order from this delivery' }).getAttribute('href')).toBe(`/purchase-orders/from-delivery/${grnId}`);
    expect(screen.queryByRole('button', { name: 'Record delivery' })).toBeNull();
    expectEachMessageOnce(container);
  });
});
