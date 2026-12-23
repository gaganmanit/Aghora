import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, testQueryClient } from '../../test-utils';
import { PoForm } from './PoForm';
import type { Item, PoDetail, VendorRow } from './types';

const server = setupServer(), owner = user('owner');
const itemId = newId(), vendorId = newId();
const T0 = '2026-12-13T00:00:00.000Z';
const item: Item = { id: itemId, code: 'FIC-CEM', name: 'Fictional cement', category: 'material', uom: 'bag', hsnSac: null, gstBps: 1800, reorderLevel: null, active: true, createdAt: T0 };
const vendor: VendorRow = { id: vendorId, name: 'Fictional supplier', tradeName: null, gstin: null, pan: null, stateCode: '23', phone: null, address: null, creditDays: 30, verificationStatus: 'verified', verifiedAt: T0, active: true, itemCount: 1, openOrders: 0, openValuePaise: 0 };
const po = (ratePaise: number): PoDetail => ({
  id: newId(), docNo: null, vendorId, vendorName: vendor.name, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
  poDate: '2026-12-20', expectedDate: null, placeOfSupply: '23', interState: false, terms: null, notes: null, status: 'draft', receiptStatus: 'open', shortCloseReason: null,
  issuedAt: null, createdAt: T0, updatedAt: T0, createdBy: owner.id, createdByName: owner.name, createdByRole: 'owner',
  vendor: { name: vendor.name, tradeName: null, phone: null }, site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
  lines: [{ id: newId(), lineNo: 1, itemId, itemCode: item.code, description: item.name, hsnSac: null, unit: item.uom, qty: '10.000', ratePaise, gstBps: 1800, receivedQty: '0.000', rejectedQty: '0.000', indentLineId: null, indentId: null, indentNo: null }],
  receipts: [], history: [],
});
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/items', () => HttpResponse.json([item])),
    http.get('/api/vendors', () => HttpResponse.json([vendor])),
    http.get('/api/vendor-items', () => HttpResponse.json([])),
    http.get(`/api/items/${itemId}/purchase-history`, () => HttpResponse.json({
      rows: [{ poId: newId(), poNo: 'PO/26-27/00012', date: '2026-12-12', vendorName: 'Sharma Traders', projectCode: 'P-1', qty: '50.000', ratePaise: 38_000 }],
    })),
  );
});

describe('last rate paid on a PO line', () => {
  it('warns above 5%', async () => {
    render(<QueryClientProvider client={testQueryClient()}><PoForm po={po(40_000)} onSaved={vi.fn()} /></QueryClientProvider>);
    expect(await screen.findByText('Last paid ₹380 on 12 Dec (Sharma Traders)')).toBeTruthy();
    expect(screen.getByText('5.3% above the last order')).toBeTruthy();
    const rate = screen.getByLabelText('Line 1 rate');
    await userEvent.clear(rate);
    await userEvent.type(rate, '390');
    fireEvent.blur(rate);
    await waitFor(() => expect(screen.queryByText(/above the last order/)).toBeNull());
    expect(screen.getByText('Last paid ₹380 on 12 Dec (Sharma Traders)')).toBeTruthy();
  });
});

describe('item page', () => {
  it('lists the last 10 orders, newest first', async () => {
    server.use(
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/approvals/inbox', () => HttpResponse.json([])),
      http.get(`/api/items/${itemId}`, () => HttpResponse.json({ ...item, vendors: [], stock: [] })),
    );
    renderApp(`/items/${itemId}`);
    const table = await screen.findByRole('table', { name: 'Last 10 orders' });
    expect(within(table).getByText('PO/26-27/00012')).toBeTruthy();
    expect(within(table).getByText('Sharma Traders')).toBeTruthy();
    expect(within(table).getByText('₹380.00')).toBeTruthy();
  });
});
