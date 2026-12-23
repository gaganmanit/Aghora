import { tdsSectionLabel } from '@aghora/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, renderWithQuery, testQueryClient } from '../../test-utils';
import { BillDetailPage } from './BillDetailPage';
import { BillForm } from './BillForm';
import type { BillDetail } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/purchase-orders', () => HttpResponse.json([])),
    http.get('/api/purchase-bills/open-grns', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
  );
});

/** The value shown next to a label in a totals panel. */
function total(panel: string, label: string | RegExp): string {
  const dt = within(screen.getByRole('region', { name: panel })).getByText(label);
  return dt.nextElementSibling!.textContent!;
}

/** Fills the brief's example: 10 bags of cement at ₹350 + 18% from an MP contractor, TDS 194C-OTH. */
async function fillCementBill() {
  await userEvent.selectOptions(await screen.findByLabelText('Supplier'), PARTIES.contractor.id);
  await userEvent.type(screen.getByLabelText('Bill number'), 'INV-12');
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Project' }), PROJECT.id);
  await userEvent.selectOptions(screen.getByLabelText('TDS section'), '194C-OTH');
  await userEvent.type(screen.getByLabelText('Line 1 description'), 'Cement OPC 53');
  await userEvent.type(screen.getByLabelText('Line 1 HSN/SAC'), '2523');
  await userEvent.selectOptions(screen.getByLabelText('Line 1 account'), ACCOUNTS.materials.id);
  await userEvent.type(screen.getByLabelText('Line 1 quantity'), '10');
  await userEvent.type(screen.getByLabelText('Line 1 unit'), 'bag');
  await userEvent.type(screen.getByLabelText('Line 1 rate'), '350');
}

describe('Bill entry', () => {
  it('works out the totals live with the server maths (10 × ₹350 @ 18% intra-state, 194C-OTH)', async () => {
    let posted: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/purchase-bills', async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: newId(), lines: [] }, { status: 201 });
      }),
    );
    const onSaved = vi.fn();
    renderWithQuery(<BillForm onSaved={onSaved} />);
    await fillCementBill();
    expect((screen.getByLabelText('Line 1 GST rate') as HTMLSelectElement).value).toBe('1800');
    expect(screen.getByText(`GSTIN ${PARTIES.contractor.gstin} · State 23 Madhya Pradesh`)).toBeTruthy();

    expect(total('Bill totals', 'Taxable value')).toBe('₹3,500.00');
    expect(total('Bill totals', 'CGST')).toBe('₹315.00');
    expect(total('Bill totals', 'SGST')).toBe('₹315.00');
    expect(within(screen.getByRole('region', { name: 'Bill totals' })).queryByText('IGST')).toBeNull();
    expect(total('Bill totals', 'Round off')).toBe('₹0.00');
    expect(total('Bill totals', 'Bill total')).toBe('₹4,130.00');
    expect(total('Bill totals', `TDS ${tdsSectionLabel('194C-OTH')} @ 2%`)).toBe('-₹70.00');
    expect(total('Bill totals', 'Payable to supplier')).toBe('₹4,060.00');

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(posted).toEqual({
      purchaseOrderId: null,
      partyId: PARTIES.contractor.id,
      billNo: 'INV-12',
      billDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      projectId: PROJECT.id,
      placeOfSupply: '23',
      tdsSection: '194C-OTH',
      notes: null,
      openGrnNote: null,
      lines: [
        { description: 'Cement OPC 53', hsnSac: '2523', accountId: ACCOUNTS.materials.id, projectId: null, qty: '10', unit: 'bag', ratePaise: 35_000, gstBps: 1800, itcEligible: true, poLineId: null },
      ],
    });
  });

  it('shows DUPLICATE_BILL_NO on the bill number field', async () => {
    server.use(
      http.post('/api/purchase-bills', () =>
        HttpResponse.json({ code: 'DUPLICATE_BILL_NO', message: 'This supplier already has bill INV-12 in the same financial year' }, { status: 409 }),
      ),
    );
    renderWithQuery(<BillForm onSaved={() => {}} />);
    await fillCementBill();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    const field = screen.getByLabelText('Bill number');
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    const fieldBox = field.closest('label')!.parentElement!;
    expect(within(fieldBox).getByRole('alert').textContent).toBe('This supplier already has bill INV-12 in the same financial year');
    // Shown once, on the field, not again in a banner.
    expect(screen.getAllByText('This supplier already has bill INV-12 in the same financial year')).toHaveLength(1);
  });

  it('offers only expense ledgers and fixed-asset ledgers under 1200 for lines', async () => {
    renderWithQuery(<BillForm onSaved={() => {}} />);
    const select = (await screen.findByLabelText('Line 1 account')) as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value).filter(Boolean);
    expect(values.sort()).toEqual([ACCOUNTS.materials.id, ACCOUNTS.office.id, ACCOUNTS.machinery.id].sort());
  });

  it('uses IGST for a supplier from another state, and warns when the supplier has no state', async () => {
    server.use(
      http.get('/api/parties', () =>
        HttpResponse.json([{ ...PARTIES.contractor, stateCode: '27', gstin: '27ABCDE1234F1Z5' }, PARTIES.vendor]),
      ),
    );
    renderWithQuery(<BillForm onSaved={() => {}} />);
    await fillCementBill();
    expect(total('Bill totals', 'IGST')).toBe('₹630.00');
    expect(screen.queryByText(/has no state or GSTIN/)).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText('Supplier'), PARTIES.vendor.id);
    expect(screen.getByText(/Shree Traders has no state or GSTIN/)).toBeTruthy();
  });

  it('checks the lines before saving', async () => {
    const post = vi.fn();
    server.use(http.post('/api/purchase-bills', post));
    renderWithQuery(<BillForm onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('Supplier'), PARTIES.contractor.id);
    await userEvent.type(screen.getByLabelText('Bill number'), 'B-1');
    await userEvent.type(screen.getByLabelText('Line 1 description'), 'Steel');
    await userEvent.selectOptions(screen.getByLabelText('Line 1 account'), ACCOUNTS.materials.id);
    await userEvent.type(screen.getByLabelText('Line 1 quantity'), '1.2345');
    await userEvent.type(screen.getByLabelText('Line 1 unit'), 'kg');
    await userEvent.type(screen.getByLabelText('Line 1 rate'), '12.345');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    expect(await screen.findByText('Enter a quantity above zero, up to 3 decimals')).toBeTruthy();
    expect(screen.getByText('Enter a valid amount')).toBeTruthy();
    expect(screen.getByText('Materials needs a project')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });
});

const accountant = user('accountant');
const manager = user('manager');

function billDetail(over: Partial<BillDetail> = {}): BillDetail {
  return {
    id: newId(),
    partyId: PARTIES.contractor.id,
    partyName: PARTIES.contractor.name,
    billNo: 'INV-12',
    billDate: '2026-12-11',
    fy: '26-27',
    projectId: PROJECT.id,
    placeOfSupply: '23',
    interState: false,
    tdsSection: '194C-OTH',
    tdsBps: 200,
    notes: null,
    taxablePaise: 350_000,
    cgstPaise: 31_500,
    sgstPaise: 31_500,
    igstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 413_000,
    tdsPaise: 7_000,
    payablePaise: 406_000,
    status: 'submitted',
    docNo: null,
    journalEntryId: null,
    createdBy: accountant.id,
    createdByName: 'Asha',
    createdByRole: 'accountant',
    createdAt: '2026-12-11T04:00:00Z',
    updatedAt: '2026-12-11T04:00:00Z',
    lines: [
      {
        lineNo: 1,
        description: 'Cement OPC 53',
        hsnSac: '2523',
        accountId: ACCOUNTS.materials.id,
        projectId: null,
        qty: '10.000',
        unit: 'bag',
        ratePaise: 35_000,
        gstBps: 1800,
        itcEligible: true,
        taxablePaise: 350_000,
        cgstPaise: 31_500,
        sgstPaise: 31_500,
        igstPaise: 0,
      },
    ],
    attachments: [],
    history: [
      { action: 'submit', fromStatus: 'draft', toStatus: 'submitted', actorId: accountant.id, actorName: 'Asha', actorRole: 'accountant', comment: null, at: '2026-12-11T05:00:00Z' },
    ],
    ...over,
  };
}

describe('Bill detail', () => {
  it('a manager sees Verify on an accountant’s submitted bill (creator role from the bill), with names in the history', async () => {
    const bill = billDetail();
    let verified = false;
    server.use(
      http.get('/api/me', () => HttpResponse.json(manager)),
      http.get(`/api/purchase-bills/${bill.id}`, () => HttpResponse.json(bill)),
      http.post(`/api/purchase-bills/${bill.id}/verify`, () => {
        verified = true;
        return HttpResponse.json({ ...bill, status: 'verified' });
      }),
    );
    renderApp(`/bills/${bill.id}`);
    expect(await screen.findByRole('heading', { name: 'Purchase bill INV-12' })).toBeTruthy();
    expect(screen.getByText('10 bag')).toBeTruthy();
    expect(total('Bill totals', 'Payable to supplier')).toBe('₹4,060.00');
    expect(screen.getByText(/· Asha \(accountant\)/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(verified).toBe(true));
  });

  it('shows a money-free (supervisor) copy read-only without crashing', async () => {
    const supervisor = user('supervisor');
    const full = billDetail();
    const { createdByName: _n, createdByRole: _r, attachments: _a, ...rest } = full;
    const moneyFree = {
      ...rest,
      taxablePaise: undefined,
      cgstPaise: undefined,
      sgstPaise: undefined,
      igstPaise: undefined,
      roundOffPaise: undefined,
      totalPaise: undefined,
      tdsPaise: undefined,
      payablePaise: undefined,
      tdsBps: undefined,
      lines: full.lines.map(({ lineNo, description, hsnSac, accountId, projectId, qty, unit, gstBps, itcEligible }) => ({
        lineNo, description, hsnSac, accountId, projectId, qty, unit, gstBps, itcEligible,
      })),
      history: full.history.map(({ actorName: _x, actorRole: _y, ...h }) => h),
    };
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get(`/api/purchase-bills/${full.id}`, () => HttpResponse.json(JSON.parse(JSON.stringify(moneyFree)))),
    );
    const qc = testQueryClient();
    const root = createRootRoute();
    const page = createRoute({ getParentRoute: () => root, path: '/', component: () => <BillDetailPage id={full.id} /> });
    const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'Purchase bill INV-12' })).toBeTruthy();
    expect(screen.getByText('Cement OPC 53')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Bill totals' })).toBeNull();
    expect(screen.queryByText(/₹/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verify' })).toBeNull();
  });
});
