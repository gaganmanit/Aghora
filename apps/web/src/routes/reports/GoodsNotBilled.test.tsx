import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 10, 1.2: goods received, not billed, delivery by delivery. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const poId = newId();
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'tok', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/reports/goods-not-billed', ({ request }) => {
      expect(new URL(request.url).searchParams.get('asOf')).toBe('2026-11-30');
      return HttpResponse.json({
        asOf: '2026-11-30',
        rows: [
          { grnId: newId(), grnNo: 'GRN/26-27/00007', grnDate: '2026-11-12', ageDays: 18, vendorId: PARTIES.vendor.id, vendorName: 'Shree Cement Traders (fictional)', projectId: PROJECT.id, projectCode: PROJECT.code, purchaseOrderId: poId, poNo: 'PO/26-27/00004', valuePaise: 380_000 },
        ],
        totalPaise: 380_000,
        ledgerPaise: 400_000,
        differencePaise: 20_000,
        waitingForOrder: 1,
        waiting: [{ grnId: newId(), grnDate: '2026-11-20', vendorName: 'Narmada Sand Suppliers (fictional)', projectCode: PROJECT.code, challanNo: 'CH-9' }],
      });
    }),
  );
});

describe('goods not billed', () => {
  it('Create bill opens the order', async () => {
    const { container } = renderApp('/reports?tab=goods-not-billed&asOf=2026-11-30');
    const table = await screen.findByRole('table', { name: 'Goods received, not billed' });
    expect(within(table).getByText('Shree Cement Traders (fictional)')).toBeTruthy();
    expect(within(table).getAllByText('₹3,800.00')).toHaveLength(2);
    const link = within(table).getByRole('link', { name: 'Create bill' });
    expect(link.getAttribute('href')).toBe(`/bills/new?poId=${poId}`);
    expect(screen.getByText(/differs from the ledger by ₹200.00/)).toBeTruthy();
    expect(screen.getByText(/Waiting for an order/)).toBeTruthy();
    expect(screen.getByText(/Narmada Sand Suppliers/)).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
