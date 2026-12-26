import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import { RaBillForm } from './RaBillForm';
import type { RaPreview } from './types';

// Pass 11, 3.8: an RA bill dated in a locked month is posted on the first open day. Fictional names.
const server = setupServer();
const woId = newId();
const contractorId = newId();
const preview: RaPreview = {
  contractorId, interState: false, gstRegistered: false, itcEligible: true, retentionBps: 500, tdsSection: null, tdsBps: 0, previousGrossPaise: 0,
  grossPaise: 1_000_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 1_000_000, retentionPaise: 50_000, tdsPaise: 0,
  advanceRecoveryPaise: 0, deductionsPaise: 0, netPayablePaise: 950_000,
  lines: [{ lineNo: 1, woItemId: newId(), description: 'Fictional brickwork', uom: 'cum', contractQty: '100.000', prevQty: '0.000', thisQty: '10.000', cumulativeQty: '10.000', ratePaise: 100_000, gstBps: 0, taxablePaise: 1_000_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }],
  measurements: [{ id: newId(), docNo: 'MB/26-27/00021', mbDate: '2026-11-20' }],
  advance: { agreedPaise: 0, outstandingPaise: 0, onLedgerPaise: 0, defaultPaise: 0 },
};
const wo = { id: woId, docNo: 'WO/26-27/00021', title: 'Fictional masonry', contractorId, contractorName: 'Fictional civil works', status: 'posted', workStatus: 'open' };

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('RA bill posting date (Pass 11, 3.8)', () => {
  it('a locked month offers the first open day', async () => {
    let created: Record<string, unknown> | null = null;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.get('/api/work-orders', () => HttpResponse.json([wo])),
      http.get('/api/work-orders/:id/ra-preview', () => HttpResponse.json(preview)),
      http.get('/api/wastage/recoverable', () => HttpResponse.json({ contractorId, totalPaise: 0, recoveries: [] })),
      // November 2026 is locked; December is open.
      http.get('/api/periods/first-open', ({ request }) => {
        const date = new URL(request.url).searchParams.get('date')!;
        return HttpResponse.json({ date: date < '2026-12-01' ? '2026-12-01' : date });
      }),
      http.post('/api/ra-bills', async ({ request }) => {
        created = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ code: 'STOP', message: 'Stopped by the test.' }, { status: 422 });
      }),
    );
    const qc = testQueryClient();
    const root = createRootRoute({ component: () => <RaBillForm workOrderId={woId} onSaved={vi.fn()} /> });
    const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const billDate = await screen.findByLabelText('Bill date');
    expect(screen.queryByLabelText('Posting date')).toBeNull();
    fireEvent.change(billDate, { target: { value: '2026-11-28' } });
    const posting = (await screen.findByLabelText('Posting date')) as HTMLInputElement;
    expect(posting.value).toBe('2026-12-01');
    expect(screen.getByText('November 2026 is locked. CA to confirm which month the input tax and TDS fall in.')).toBeTruthy();
    await screen.findByText('Fictional brickwork');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ workOrderId: woId, billDate: '2026-11-28', postingDate: '2026-12-01' });
  });

  it('review C-1: a bill dated before the opening posts on the start day, and says why', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.get('/api/work-orders', () => HttpResponse.json([wo])),
      http.get('/api/work-orders/:id/ra-preview', () => HttpResponse.json(preview)),
      http.get('/api/wastage/recoverable', () => HttpResponse.json({ contractorId, totalPaise: 0, recoveries: [] })),
      http.get('/api/periods/first-open', ({ request }) => {
        const date = new URL(request.url).searchParams.get('date')!;
        return HttpResponse.json(date < '2026-12-01' ? { date: '2026-12-01', reason: 'opening', openingAsOf: '2026-12-01' } : { date, reason: null, openingAsOf: '2026-12-01' });
      }),
    );
    const qc = testQueryClient();
    const root = createRootRoute({ component: () => <RaBillForm workOrderId={woId} onSaved={vi.fn()} /> });
    const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByLabelText('Bill date'), { target: { value: '2026-11-28' } });
    const posting = (await screen.findByLabelText('Posting date')) as HTMLInputElement;
    expect(posting.value).toBe('2026-12-01');
    expect(screen.getByText('The books start on 1 Dec 2026, so this bill posts on that day. CA to confirm which month the input tax and TDS fall in.')).toBeTruthy();
  });
});
