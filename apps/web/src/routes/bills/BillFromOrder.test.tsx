import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { PoDetail } from '../purchase/types';

/** Pass 9, 1.6: the supplier's bill entered straight from the order or the delivery. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');
const manager = user('manager');
const T0 = '2026-12-13T00:00:00.000Z';
const poId = newId(), poLineId = newId(), itemId = newId();
const grni = { ...ACCOUNTS.creditors, id: newId(), systemKey: '2170', code: '2170', name: 'Goods received not invoiced', controlPartyType: null };
const order: PoDetail = {
  id: poId, docNo: 'PO/26-27/00041', vendorId: PARTIES.vendor.id, vendorName: PARTIES.vendor.name, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
  poDate: '2026-12-10', expectedDate: null, placeOfSupply: '23', interState: false, terms: null, notes: null, status: 'posted', receiptStatus: 'received', shortCloseReason: null,
  issuedAt: T0, createdAt: T0, updatedAt: T0, createdBy: accountant.id, createdByName: accountant.name, createdByRole: 'accountant', taxablePaise: 3_500_000, cgstPaise: 315_000, sgstPaise: 315_000, igstPaise: 0, roundOffPaise: 0, totalPaise: 4_130_000,
  vendor: { name: PARTIES.vendor.name, tradeName: null, phone: null }, site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
  lines: [{ id: poLineId, lineNo: 1, itemId, itemCode: 'FIC-CEM', description: 'Fictional cement', hsnSac: '2523', unit: 'bag', qty: '100.000', ratePaise: 35_000, gstBps: 1800, taxablePaise: 3_500_000, cgstPaise: 315_000, sgstPaise: 315_000, igstPaise: 0, receivedQty: '100.000', rejectedQty: '0.000', billedQty: '60.000', indentLineId: null, indentId: null, indentNo: null }],
  receipts: [], bills: [], history: [],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/accounts', () => HttpResponse.json([...Object.values(ACCOUNTS), grni])),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/purchase-orders', () => HttpResponse.json([{ id: poId, docNo: order.docNo, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, vendorId: PARTIES.vendor.id, vendorName: PARTIES.vendor.name, status: 'posted', placeOfSupply: '23', totalPaise: order.totalPaise }])),
    http.get(`/api/purchase-orders/${poId}`, () => HttpResponse.json(order)),
    http.get(`/api/purchase-orders/${poId}/billable`, () =>
      HttpResponse.json({
        purchaseOrderId: poId, docNo: order.docNo, vendorId: PARTIES.vendor.id, projectId: PROJECT.id, status: 'posted',
        lines: [{ poLineId, itemId, description: 'Fictional cement', hsnSac: '2523', unit: 'bag', ratePaise: 35_000, gstBps: 1800, orderedQty: '100.000', receivedQty: '100.000', billedQty: '60.000', billableQty: '40.000' }],
      }),
    ),
    http.get('/api/purchase-bills/open-grns', () => HttpResponse.json([])),
  );
});

describe("enter the supplier's bill from the order", () => {
  it("opens with the order's open lines", async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(accountant)));
    renderApp(`/purchase-orders/${poId}`);
    const link = await screen.findByRole('link', { name: "Enter supplier's bill" });
    expect(link.getAttribute('href')).toBe(`/bills/new?poId=${poId}`);
    link.click();
    expect(await screen.findByRole('heading', { name: 'New purchase bill' })).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText('Supplier')).toHaveProperty('value', PARTIES.vendor.id));
    await waitFor(() => expect(screen.getByLabelText('Against purchase order')).toHaveProperty('value', poId));
    await waitFor(() => expect(screen.getAllByDisplayValue('40')).toHaveLength(1));
    expect(screen.getByDisplayValue('Fictional cement')).toBeTruthy();
    expect(screen.getByText(`Bill project: ${PROJECT.code} ${PROJECT.name}`)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it("no button without bills.create", async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(manager)));
    renderApp(`/purchase-orders/${poId}`);
    expect(await screen.findByRole('heading', { name: `Purchase order ${order.docNo}` })).toBeTruthy();
    expect(screen.queryByRole('link', { name: "Enter supplier's bill" })).toBeNull();
  });
});
