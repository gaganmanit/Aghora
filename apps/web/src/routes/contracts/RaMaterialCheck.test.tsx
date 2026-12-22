import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { todayIst } from '../../workflow';
import { RaBillForm } from './RaBillForm';
import type { RaPreview } from './types';

const server = setupServer(),
  maker = user('accountant');
const woId = newId(),
  contractorId = newId(),
  cement = newId();
const date = todayIst();
const preview: RaPreview = {
  contractorId,
  interState: false,
  gstRegistered: false,
  itcEligible: true,
  retentionBps: 500,
  tdsSection: null,
  tdsBps: 0,
  previousGrossPaise: 0,
  grossPaise: 1000000,
  cgstPaise: 0,
  sgstPaise: 0,
  igstPaise: 0,
  roundOffPaise: 0,
  totalPaise: 1000000,
  retentionPaise: 50000,
  tdsPaise: 0,
  advanceRecoveryPaise: 100000,
  deductionsPaise: 0,
  netPayablePaise: 850000,
  lines: [
    {
      lineNo: 1,
      woItemId: newId(),
      description: 'Fictional measured wall',
      uom: 'sqm',
      contractQty: '100.000',
      prevQty: '0.000',
      thisQty: '10.000',
      cumulativeQty: '10.000',
      ratePaise: 100000,
      gstBps: 0,
      taxablePaise: 1000000,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
    },
  ],
  measurements: [{ id: newId(), docNo: 'MB/26-27/00015', mbDate: date }],
  advance: { agreedPaise: 1000000, outstandingPaise: 1000000, onLedgerPaise: 1000000, defaultPaise: 100000 },
  materialCheck: [
    {
      itemId: cement,
      itemName: 'Cement OPC 53',
      uom: 'bag',
      normQtyPerUnit: '8.000',
      tolerancePct: 3,
      measuredQtyToDate: '25.000',
      expectedQty: '200.000',
      allowedQty: '206.000',
      issuedQtyToDate: '218.000',
      excessQty: '12.000',
      avgRatePaise: 38_000,
      excessValuePaise: 456_000,
      deductedBeforePaise: 200_000,
      suggestedPaise: 256_000,
    },
  ],
};
const wo = {
  id: woId,
  docNo: 'WO/26-27/00015',
  title: 'Fictional masonry',
  contractorId,
  contractorName: 'Fictional civil works',
  status: 'posted',
  workStatus: 'open',
};
let creates: Array<{ deductions: unknown[] }>;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  creates = [];
  server.use(
    http.get('/api/work-orders', () => HttpResponse.json([wo])),
    http.get('/api/work-orders/:id/ra-preview', () => HttpResponse.json(preview)),
    http.get('/api/wastage/recoverable', () => HttpResponse.json({ contractorId, totalPaise: 0, recoveries: [] })),
    http.post('/api/ra-bills', async ({ request }) => {
      creates.push((await request.json()) as { deductions: unknown[] });
      return HttpResponse.json({ code: 'STOP', message: 'Stopped by the test after reading the request.' }, { status: 409 });
    }),
  );
});
function mount() {
  const root = createRootRoute({ component: () => <RaBillForm workOrderId={woId} onSaved={vi.fn()} /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) });
  return render(
    <QueryClientProvider client={testQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

it('shows material against the norm and adds the suggested deduction, still editable', async () => {
  const { container } = mount();
  const panel = await screen.findByRole('region', { name: 'Material against the norm' }, { timeout: 4000 });
  const p = within(panel);
  expect(p.getByText('Cement OPC 53')).toBeTruthy();
  expect(panel.textContent).toContain('218 bag issued');
  expect(panel.textContent).toContain('206 bag allowed');
  expect(panel.textContent).toContain('12 bag over');
  expect(panel.textContent).toContain('₹2,000.00 deducted on earlier bills');
  await userEvent.click(p.getByRole('button', { name: 'Add excess material deduction' }));
  expect(p.queryByRole('button', { name: 'Add excess material deduction' })).toBeNull();
  expect(screen.getByLabelText('Kind')).toHaveProperty('value', 'excess_material');
  expect(screen.getByLabelText('Reason')).toHaveProperty('value', 'Cement OPC 53: 12 bag over the norm');
  const amount = screen.getByLabelText(/^Amount/);
  expect(amount).toHaveProperty('value', '2560.00');
  await userEvent.clear(amount);
  await userEvent.type(amount, '2000');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]!.deductions).toEqual([{ kind: 'excess_material', reason: 'Cement OPC 53: 12 bag over the norm', amountPaise: 200_000 }]);
  expectEachMessageOnce(container);
}, 20_000);

it('within the norm: nothing to add', async () => {
  preview.materialCheck = preview.materialCheck!.map((r) => ({ ...r, issuedQtyToDate: '205.000', excessQty: '0.000', excessValuePaise: 0, deductedBeforePaise: 0, suggestedPaise: 0 }));
  mount();
  const panel = await screen.findByRole('region', { name: 'Material against the norm' }, { timeout: 4000 });
  expect(panel.textContent).toContain('Within the norm');
  expect(within(panel).queryByRole('button', { name: 'Add excess material deduction' })).toBeNull();
}, 20_000);
