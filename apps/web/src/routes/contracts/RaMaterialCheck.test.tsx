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
import type { RaDetail, RaPreview } from './types';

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
  materialCheck: [],
};
const row = {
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
      orderCount: 1,
};
const savedId = newId();
const draft = (): RaDetail =>
  ({
    ...preview,
    id: savedId,
    docNo: null,
    raSeq: 1,
    workOrderId: woId,
    woNo: 'WO/26-27/00015',
    woTitle: 'Fictional masonry',
    woDate: date,
    woValuePaise: 10000000,
    contractModel: 'labour_only',
    contractorName: 'Fictional civil works',
    projectId: PROJECT.id,
    projectCode: PROJECT.code,
    projectName: PROJECT.name,
    billDate: date,
    fy: '26-27',
    contractorBillNo: 'FIC-15',
    placeOfSupply: '23',
    notes: null,
    journalEntryId: null,
    contractor: { name: 'Fictional civil works', gstin: null, pan: null, stateCode: '23', phone: null, address: null },
    site: { code: PROJECT.code, name: PROJECT.name, siteAddress: 'Fictional site', stateCode: '23' },
    lines: preview.lines.map((line) => ({ ...line, measureType: 'area' })),
    deductions: [],
    cumulativeGrossPaise: preview.grossPaise,
    attachments: [],
    history: [],
    createdBy: maker.id,
    createdByName: maker.name,
    createdAt: date + 'T04:30:00Z',
    updatedAt: date + 'T04:30:00Z',
    status: 'draft',
  }) as unknown as RaDetail;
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
let previewReads: number;
let saveOk: boolean;
let checkReads: number;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  creates = [];
  preview.materialCheck = [{ ...row }];
  previewReads = 0;
  checkReads = 0;
  saveOk = false;
  server.use(
    http.get('/api/work-orders', () => HttpResponse.json([wo])),
    http.get('/api/work-orders/:id/ra-preview', () => {
      previewReads++;
      return HttpResponse.json(preview);
    }),
    http.get('/api/ra-bills/:id/material-check', () => {
      checkReads++;
      return HttpResponse.json(preview.materialCheck);
    }),
    http.patch('/api/ra-bills/:id', () => HttpResponse.json(draft())),
    http.get('/api/wastage/recoverable', () => HttpResponse.json({ contractorId, totalPaise: 0, recoveries: [] })),
    http.post('/api/ra-bills', async ({ request }) => {
      creates.push((await request.json()) as { deductions: unknown[] });
      if (saveOk) return HttpResponse.json(draft(), { status: 201 });
      return HttpResponse.json({ code: 'STOP', message: 'Stopped by the test after reading the request.' }, { status: 409 });
    }),
  );
});
function mount(ra?: RaDetail, onSaved = vi.fn()) {
  const root = createRootRoute({ component: () => <RaBillForm ra={ra} workOrderId={woId} onSaved={onSaved} /> });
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

it('a contractor holding several orders, with material given without an order: the contractor total, no deduction offered', async () => {
  preview.materialCheck = preview.materialCheck!.map((r) => ({ ...r, orderCount: 2, unassignedQty: '5.000', suggestedPaise: 0 }));
  const { container } = mount();
  const panel = await screen.findByRole('region', { name: 'Material against the norm' }, { timeout: 4000 });
  expect(panel.textContent).toContain('Contractor total across 2 orders');
  expect(panel.textContent).toContain('Given without an order: 5 bag. Name the order on new issues to split them.');
  expect(within(panel).queryByRole('button', { name: 'Add excess material deduction' })).toBeNull();
  expectEachMessageOnce(container);
}, 20_000);

it('Pass 8, 3.4: several orders, every issue naming its order: this order alone, and the excess suggested', async () => {
  preview.materialCheck = preview.materialCheck!.map((r) => ({ ...r, orderCount: 2, unassignedQty: '0.000' }));
  mount();
  const panel = await screen.findByRole('region', { name: 'Material against the norm' }, { timeout: 4000 });
  expect(panel.textContent).toContain('This order only (the contractor has 2 orders here)');
  expect(panel.textContent).not.toContain('Contractor total');
  expect(within(panel).getByRole('button', { name: 'Add excess material deduction' })).toBeTruthy();
}, 20_000);

it('shows the material check while a draft bill is edited, and reads it again after saving', async () => {
  const onSaved = vi.fn();
  mount(draft(), onSaved);
  const panel = await screen.findByRole('region', { name: 'Material against the norm' }, { timeout: 4000 });
  expect(panel.textContent).toContain('12 bag over');
  expect(checkReads).toBe(1);
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  await waitFor(() => expect(checkReads).toBe(2));
}, 20_000);

it('does not read the preview again after a new bill is saved', async () => {
  saveOk = true;
  const onSaved = vi.fn();
  mount(undefined, onSaved);
  await screen.findByRole('region', { name: 'Material against the norm' }, { timeout: 4000 });
  expect(previewReads).toBe(1);
  await userEvent.type(screen.getByPlaceholderText('As on their bill or invoice'), 'FIC-16');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 200));
  expect(previewReads).toBe(1);
}, 20_000);
