import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import { todayIst } from '../../workflow';
import { RaBillForm } from './RaBillForm';
import { recoverableKey, type RaDetail, type RaPreview, type Recoverable } from './types';

const server = setupServer(),
  maker = user('accountant');
const woId = newId(),
  contractorId = newId(),
  savedId = newId(),
  selectedId = newId(),
  heldId = newId();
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
let data: Recoverable, readFails: boolean, orderFails: boolean, previewFails: 'network' | 'nothing' | null;
let creates: unknown[], patches: unknown[], submits: number, recoveryReads: number;
let reservationFail: boolean, submitMode: 'ok' | 'lost' | 'refused';
const row = (): Recoverable['recoveries'][number] => ({
  id: selectedId,
  projectId: PROJECT.id,
  projectCode: PROJECT.code,
  sourceType: 'wastage',
  sourceNo: 'WS/26-27/00015',
  description: 'Fictional handling loss',
  amountPaise: 10000,
  createdAt: date + 'T04:30:00Z',
  heldBy: null,
});
const detail = (): RaDetail =>
  ({
    ...preview,
    id: savedId,
    docNo: null,
    raSeq: 1,
    workOrderId: woId,
    woNo: wo.docNo,
    woTitle: wo.title,
    woDate: date,
    woValuePaise: 10000000,
    contractModel: 'labour_only',
    contractorName: wo.contractorName,
    projectId: PROJECT.id,
    projectCode: PROJECT.code,
    projectName: PROJECT.name,
    billDate: date,
    fy: '26-27',
    contractorBillNo: 'FIC-15',
    placeOfSupply: '23',
    notes: 'Keep this negotiation',
    journalEntryId: null,
    contractor: { name: wo.contractorName, gstin: null, pan: null, stateCode: '23', phone: null, address: null },
    site: { code: PROJECT.code, name: PROJECT.name, siteAddress: 'Fictional site', stateCode: '23' },
    lines: preview.lines.map((line) => ({ ...line, measureType: 'area' })),
    deductions: [],
    cumulativeGrossPaise: preview.grossPaise,
    attachments: [],
    history: [],
    createdBy: maker.id,
    createdByName: maker.name,
    createdAt: date + 'T04:30:00Z',
    status: 'draft',
  }) as RaDetail;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  data = {
    contractorId,
    totalPaise: 30000,
    recoveries: [
      row(),
      {
        ...row(),
        id: heldId,
        sourceNo: 'AW/26-27/00020',
        sourceType: 'asset_writeoff',
        amountPaise: 20000,
        heldBy: { raBillId: newId(), raSeq: 7, status: 'draft' },
      },
    ],
  };
  readFails = false;
  orderFails = false;
  previewFails = null;
  creates = [];
  patches = [];
  submits = 0;
  recoveryReads = 0;
  reservationFail = false;
  submitMode = 'ok';
  server.use(
    http.get('/api/work-orders', () => (orderFails ? new HttpResponse(null, { status: 503 }) : HttpResponse.json([wo]))),
    http.get('/api/work-orders/:id/ra-preview', () =>
      previewFails === 'nothing'
        ? HttpResponse.json({ code: 'NOTHING_TO_BILL', message: 'No unheld measurements' }, { status: 422 })
        : previewFails
          ? new HttpResponse(null, { status: 503 })
          : HttpResponse.json(preview),
    ),
    http.get('/api/wastage/recoverable', () => {
      recoveryReads++;
      return readFails ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(data);
    }),
    http.post('/api/ra-bills', async ({ request }) => {
      creates.push(await request.json());
      return reservationFail
        ? HttpResponse.json({ code: 'RECOVERY_ON_OTHER_BILL', message: 'This loss is held by another bill.' }, { status: 409 })
        : HttpResponse.json(detail(), { status: 201 });
    }),
    http.patch('/api/ra-bills/:id', async ({ request }) => {
      patches.push(await request.json());
      return HttpResponse.json(detail());
    }),
    http.post('/api/ra-bills/:id/submit', () => {
      submits++;
      return submitMode === 'lost'
        ? new HttpResponse(null, { status: 503 })
        : submitMode === 'refused'
          ? HttpResponse.json({ code: 'RECOVERY_NOT_OPEN', message: 'The recovery was settled.' }, { status: 409 })
          : HttpResponse.json({ ...detail(), status: 'submitted' });
    }),
    http.get('/api/ra-bills/:id', () => HttpResponse.json(detail())),
  );
});
function mount(ra?: RaDetail) {
  const qc = testQueryClient(),
    onSaved = vi.fn();
  const root = createRootRoute({ component: () => <RaBillForm ra={ra} workOrderId={woId} onSaved={onSaved} /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { qc, onSaved };
}
async function fill() {
  await userEvent.click(await screen.findByRole('checkbox', { name: /WS\/26-27\/00015/ }));
  await userEvent.type(screen.getByPlaceholderText('As on their bill or invoice'), 'FIC-15');
  await userEvent.clear(screen.getByLabelText('Reason'));
  await userEvent.type(screen.getByLabelText('Reason'), 'Negotiated handling loss');
  await userEvent.type(screen.getByLabelText('Note'), 'Keep this negotiation');
  await userEvent.clear(screen.getByLabelText(/^Advance recovered/));
  await userEvent.type(screen.getByLabelText(/^Advance recovered/), '123.45');
}
function retained() {
  expect(screen.getByPlaceholderText('As on their bill or invoice')).toHaveProperty('value', 'FIC-15');
  expect(screen.getByLabelText('Note')).toHaveProperty('value', 'Keep this negotiation');
  expect(screen.getByLabelText('Reason')).toHaveProperty('value', 'Negotiated handling loss');
  expect(screen.getByLabelText(/^Advance recovered/)).toHaveProperty('value', '123.45');
  expect(screen.getByRole('checkbox', { name: /WS\/26-27\/00015/ })).toHaveProperty('checked', true);
}
const saveButton = () => screen.getByRole('button', { name: 'Save draft' });
const submitButton = () => screen.getByRole('button', { name: 'Submit' });

it('separates the available amount from recoveries held by other bills', async () => {
  mount();
  await screen.findByRole('checkbox', { name: /WS\/26-27\/00015/ }, { timeout: 10000 });
  expect(screen.getByText(/Available on this bill.*₹100\.00/)).toBeTruthy();
  expect(screen.getByText(/Held by other RA bills.*₹200\.00/)).toBeTruthy();
});
it('offers a read-only retry after the site deduction lookup fails', async () => {
  readFails = true;
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Check site deductions' }));
  await screen.findByText('Could not check site deductions');
  readFails = false;
  await userEvent.click(screen.getByRole('button', { name: 'Check site deductions' }));
  await screen.findByRole('checkbox', { name: /WS\/26-27\/00015/ });
  expect(recoveryReads).toBeGreaterThan(1);
  expect(creates).toHaveLength(0);
  expect(patches).toHaveLength(0);
});
it.each(['held', 'missing', 'amount', 'site', 'source', 'description'] as const)(
  'retains selected fields and blocks saving when a refreshed recovery is %s',
  async (change) => {
    const { qc } = mount();
    await fill();
    data = { ...data, recoveries: data.recoveries.filter((r) => r.id !== selectedId) };
    if (change !== 'missing')
      data.recoveries.unshift({
        ...row(),
        ...(change === 'held' ? { heldBy: { raBillId: newId(), raSeq: 9, status: 'draft' } } : {}),
        ...(change === 'amount' ? { amountPaise: 12000 } : {}),
        ...(change === 'site' ? { projectId: newId() } : {}),
        ...(change === 'source' ? { sourceType: 'asset_writeoff' as const } : {}),
        ...(change === 'description' ? { description: 'A different loss description' } : {}),
      });
    await act(async () => {
      await qc.refetchQueries({ queryKey: recoverableKey(contractorId) });
    });
    await screen.findByText('Site deductions need review');
    retained();
    expect(saveButton()).toHaveProperty('disabled', true);
    expect(submitButton()).toHaveProperty('disabled', true);
    expect(creates).toHaveLength(0);
    expect(patches).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Remove deduction 1' }));
    expect(saveButton()).toHaveProperty('disabled', false);
  },
);
it('rechecks a reservation refusal without changing any entered fields or writing again', async () => {
  const { onSaved } = mount();
  await fill();
  reservationFail = true;
  await userEvent.click(saveButton());
  await screen.findByText('This loss is held by another bill.');
  retained();
  expect(saveButton()).toHaveProperty('disabled', true);
  data.recoveries[0] = { ...row(), heldBy: { raBillId: newId(), raSeq: 9, status: 'draft' } };
  await userEvent.click(screen.getByRole('button', { name: 'Check site deductions' }));
  await screen.findByText('Site deductions need review');
  retained();
  expect(screen.getByRole('checkbox', { name: /WS\/26-27\/00015/ })).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(1);
  expect(onSaved).not.toHaveBeenCalled();
  data.recoveries[0] = row();
  reservationFail = false;
  await userEvent.click(screen.getByRole('button', { name: 'Check site deductions' }));
  await waitFor(() => expect(saveButton()).toHaveProperty('disabled', false));
  retained();
  expect(creates).toHaveLength(1);
});
it('blocks selected deductions during a failed cached read until a fresh read succeeds', async () => {
  const { qc } = mount();
  await fill();
  readFails = true;
  await act(async () => {
    await qc.refetchQueries({ queryKey: recoverableKey(contractorId) });
  });
  await screen.findByText('Could not check site deductions');
  retained();
  expect(saveButton()).toHaveProperty('disabled', true);
  readFails = false;
  await userEvent.click(screen.getByRole('button', { name: 'Check site deductions' }));
  await waitFor(() => expect(saveButton()).toHaveProperty('disabled', false));
  retained();
  expect(creates).toHaveLength(0);
});
it.each(['orders', 'preview'] as const)('keeps all entered values through a same-order %s refresh failure and refuses stale writes', async (which) => {
  const { qc } = mount();
  await fill();
  if (which === 'orders') orderFails = true;
  else previewFails = 'network';
  await act(async () => {
    await qc.refetchQueries({ queryKey: which === 'orders' ? ['docs', 'work_order'] : ['ra-preview'] });
  });
  retained();
  expect(saveButton()).toHaveProperty('disabled', true);
  expect(submitButton()).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(0);
  expect(patches).toHaveLength(0);
});
it.each(['create', 'edit'] as const)('keeps exact saved ID and fields after interrupted submit following %s', async (kind) => {
  const initial =
    kind === 'edit'
      ? {
          ...detail(),
          contractorBillNo: '',
          notes: null,
          deductions: [{ lineNo: 1, kind: 'wastage' as const, reason: 'Negotiated handling loss', amountPaise: 10000, recoveryId: selectedId }],
        }
      : undefined;
  const { qc, onSaved } = mount(initial);
  if (initial) {
    await screen.findByLabelText('Reason');
    await userEvent.type(screen.getByPlaceholderText('As on their bill or invoice'), 'FIC-15');
    await userEvent.type(screen.getByLabelText('Note'), 'Keep this negotiation');
    await userEvent.clear(screen.getByLabelText(/^Advance recovered/));
    await userEvent.type(screen.getByLabelText(/^Advance recovered/), '123.45');
  } else await fill();
  submitMode = 'lost';
  await userEvent.click(screen.getByRole('button', { name: kind === 'edit' ? 'Save and submit' : 'Submit' }));
  const link = await screen.findByRole('link', { name: 'Open saved bill' });
  expect(screen.getByText('Check the saved bill')).toBeTruthy();
  expect(link).toHaveProperty('href', expect.stringContaining('/ra-bills/' + savedId));
  retained();
  expect(screen.getByRole('button', { name: kind === 'edit' ? 'Save' : 'Save draft' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: kind === 'edit' ? 'Save and submit' : 'Submit' })).toHaveProperty('disabled', true);
  previewFails = 'nothing';
  await act(async () => {
    await qc.refetchQueries({ queryKey: ['ra-preview'] });
  });
  retained();
  expect(screen.getByRole('link', { name: 'Open saved bill' })).toBeTruthy();
  data.recoveries[0] = { ...row(), heldBy: { raBillId: savedId, raSeq: 1, status: 'draft' } };
  await act(async () => {
    await qc.refetchQueries({ queryKey: recoverableKey(contractorId) });
  });
  expect(screen.getByText(/Available on this bill.*₹100\.00/)).toBeTruthy();
  expect(screen.getByText(/Held by other RA bills.*₹200\.00/)).toBeTruthy();
  expect(creates).toHaveLength(kind === 'edit' ? 0 : 1);
  expect(patches).toHaveLength(kind === 'edit' ? 1 : 0);
  expect(submits).toBe(1);
  expect(onSaved).not.toHaveBeenCalled();
});
it('keeps a known saved bill after a definite submit refusal and never silently submits it again', async () => {
  mount();
  await fill();
  submitMode = 'refused';
  await userEvent.click(submitButton());
  await screen.findByRole('link', { name: 'Open saved bill' });
  retained();
  expect(saveButton()).toHaveProperty('disabled', true);
  expect(submitButton()).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(1);
  expect(submits).toBe(1);
});
it('runs one create and one submit when two clicks arrive before the pending render', async () => {
  const { onSaved } = mount();
  await fill();
  const form = saveButton().closest('form')!;
  await act(async () => {
    fireEvent.click(submitButton());
    fireEvent.click(submitButton());
    fireEvent.submit(form);
  });
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(creates).toHaveLength(1);
  expect(submits).toBe(1);
});

it('keeps the editor mounted across a bill-date preview change and recovers by a read-only retry', async () => {
  const { qc } = mount();
  await fill();
  previewFails = 'network';
  fireEvent.change(screen.getByLabelText('Bill date'), { target: { value: '2026-01-02' } });
  await screen.findByText('Check the bill basis');
  retained();
  expect(saveButton()).toHaveProperty('disabled', true);
  previewFails = null;
  await userEvent.click(screen.getByRole('button', { name: 'Check work order' }));
  await waitFor(() => expect(saveButton()).toHaveProperty('disabled', false));
  retained();
  expect(creates).toHaveLength(0);
  expect(patches).toHaveLength(0);
  expect(qc.getQueryData(['ra-preview', woId, '2026-01-02'])).toBeTruthy();
});
it('freezes order and date while the first save is in flight', async () => {
  let release!: () => void;
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.post('/api/ra-bills', async ({ request }) => {
      creates.push(await request.json());
      await response;
      return HttpResponse.json(detail(), { status: 201 });
    }),
  );
  mount();
  await fill();
  await userEvent.click(submitButton());
  await waitFor(() => expect(creates).toHaveLength(1));
  const locked = (screen.getByLabelText('Work order') as HTMLSelectElement).disabled && (screen.getByLabelText('Bill date') as HTMLInputElement).disabled;
  release();
  await waitFor(() => expect(submits).toBe(1));
  expect(locked).toBe(true);
});
it('refuses stale writes even if a preview refresh starts before the React pending render', async () => {
  const { qc } = mount();
  await fill();
  let release!: () => void;
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get('/api/work-orders/:id/ra-preview', async () => {
      await response;
      return HttpResponse.json(preview);
    }),
  );
  await act(async () => {
    const refreshing = qc.refetchQueries({ queryKey: ['ra-preview'] });
    fireEvent.click(saveButton());
    release();
    await refreshing;
  });
  expect(creates).toHaveLength(0);
  retained();
});
