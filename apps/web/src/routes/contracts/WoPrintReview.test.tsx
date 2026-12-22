import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import { woKey, type WoDetail } from './types';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());

const server = setupServer(),
  owner = user('owner'),
  id = newId(),
  itemId = newId();
const revision = '2026-12-13T06:00:00.000Z';
type PrintableWo = WoDetail & { updatedAt: string };
let current: PrintableWo, settings: typeof SETTINGS, reads: number, settingsReads: number, printed: string[], qc: QueryClient;
let reply: (() => Response | Promise<Response>) | undefined, settingsReply: (() => Response) | undefined;
let view: ReturnType<typeof render>;
const fixture = (): PrintableWo => ({
  id,
  docNo: 'WO/26-27/FICTIONAL',
  contractorId: newId(),
  contractorName: 'Fictional plaster contractor',
  projectId: PROJECT.id,
  projectCode: PROJECT.code,
  projectName: PROJECT.name,
  rateCardId: newId(),
  rateCardTitle: 'Fictional agreed rates',
  contractModel: 'labour_only',
  title: 'Fictional work order scope',
  scope: 'Fictional plaster repair',
  woDate: '2026-12-13',
  startDate: null,
  endDate: null,
  retentionBps: 500,
  advancePaise: 0,
  advanceRecoveryBps: 0,
  tdsSection: null,
  terms: 'Fictional original terms',
  valuePaise: 100000,
  status: 'posted',
  workStatus: 'open',
  closeReason: null,
  closedAt: null,
  issuedAt: revision,
  createdBy: owner.id,
  createdAt: revision,
  updatedAt: revision,
  contractor: {
    name: 'Fictional plaster contractor',
    gstin: null,
    pan: null,
    stateCode: '23',
    phone: null,
    address: 'Fictional contractor yard',
  },
  site: { code: PROJECT.code, name: PROJECT.name, siteAddress: 'Fictional site address', stateCode: '23' },
  items: [
    {
      id: itemId,
      lineNo: 1,
      rateItemId: newId(),
      description: 'Fictional plaster finish',
      uom: 'sqft',
      measureType: 'area',
      qty: '10.000',
      ratePaise: 10000,
      gstBps: 0,
      sac: null,
      normId: null,
      normName: null,
      amountPaise: 100000,
      verifiedQty: '0.000',
      pendingQty: '0.000',
      billedQty: '0.000',
      reportedQty: '0.000',
      unbilledQty: '0.000',
      exceeds: false,
    },
  ],
  milestones: [],
  measurements: [],
  history: [],
  attachments: [],
});
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  current = fixture();
  settings = [...SETTINGS];
  reads = 0;
  settingsReads = 0;
  printed = [];
  reply = undefined;
  settingsReply = undefined;
  vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(screen.getByRole('article', { name: 'Work order' }).textContent ?? '');
  });
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/work-orders/' + id, ({ request }) => {
      reads++;
      expect(request.headers.get('authorization')).toBe('Bearer t');
      return reply ? reply() : HttpResponse.json(current);
    }),
    http.get('/api/settings', () => {
      settingsReads++;
      return settingsReply ? settingsReply() : HttpResponse.json(settings);
    }),
    http.get('/api/settings/:key', ({ params }) =>
      HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null }),
    ),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
  );
});
function mount(client?: QueryClient) {
  qc = client ?? testQueryClient();
  qc.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } });
  qc.setQueryData(ME_KEY, owner);
  if (!client) {
    qc.setQueryData(woKey(id), structuredClone(current));
    qc.setQueryData(['settings'], settings);
  }
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/work-orders/' + id + '/print'] }));
  view = render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
async function open() {
  mount();
  await screen.findByRole('article', { name: 'Work order' });
  return within(screen.getByRole('article', { name: 'Work order' }));
}
const print = () => screen.getByRole('button', { name: 'Print' });

it('checks the authenticated current work order and reviews a cancellation before deliberate second Print', async () => {
  await open();
  expect(reads).toBe(0);
  current = { ...current, status: 'cancelled', updatedAt: '2026-12-13T06:01:00.000Z' };
  await userEvent.click(print());
  await screen.findByRole('status');
  expect(reads).toBe(1);
  expect(window.print).not.toHaveBeenCalled();
  expect(screen.getAllByText('CANCELLED').length).toBeGreaterThan(0);
  await userEvent.click(print());
  await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
  expect(reads).toBe(2);
  expect(printed[0]).toContain('CANCELLED');
});
it.each(['closed', 'terms', 'rate', 'company'] as const)(
  'requires review of refreshed %s before printing even when the order revision is unchanged',
  async (changed) => {
    await open();
    let expected = '';
    if (changed === 'closed') {
      current = { ...current, workStatus: 'closed' };
      expected = 'CLOSED';
    }
    if (changed === 'terms') {
      current = { ...current, terms: 'Fictional updated contract terms' };
      expected = current.terms!;
    }
    if (changed === 'rate') {
      current = { ...current, valuePaise: 125000, items: current.items.map((i) => ({ ...i, ratePaise: 12500, amountPaise: 125000 })) };
      expected = '₹1,250.00';
    }
    if (changed === 'company') {
      settings = SETTINGS.map((s) => (s.key === 'company.name' ? { ...s, value: 'Fictional updated construction company' } : s));
      expected = 'Fictional updated construction company';
    }
    await userEvent.click(print());
    await screen.findByRole('status');
    expect(window.print).not.toHaveBeenCalled();
    expect(screen.getByRole('article', { name: 'Work order' }).textContent).toContain(expected);
    await userEvent.click(print());
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    expect(printed[0]).toContain(expected);
  },
);
it.each([403, 404, 503, 'network'] as const)(
  'fails closed on %s and requires successful read-only preview recovery before printing',
  async (status) => {
    await open();
    reply = () =>
      status === 'network'
        ? HttpResponse.error()
        : HttpResponse.json({ code: 'READ_FAILED', message: 'Fictional work order check unavailable' }, { status });
    await userEvent.click(print());
    await screen.findByRole('alert');
    expect(screen.queryByRole('article', { name: 'Work order' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
    expect(window.print).not.toHaveBeenCalled();
    reply = undefined;
    await userEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    await screen.findByRole('article', { name: 'Work order' });
    expect(window.print).not.toHaveBeenCalled();
    await userEvent.click(print());
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
  },
);
it('rejects another work order identity without rendering or printing its contents', async () => {
  await open();
  reply = () => HttpResponse.json({ ...current, id: newId(), title: 'Fictional wrong private order' });
  await userEvent.click(print());
  await screen.findByRole('alert');
  expect(screen.queryByRole('article', { name: 'Work order' })).toBeNull();
  expect(screen.queryByText('Fictional wrong private order')).toBeNull();
  expect(window.print).not.toHaveBeenCalled();
});
it('does not print a redacted supervisor response after cached office access', async () => {
  await open();
  reply = () =>
    HttpResponse.json({
      ...current,
      valuePaise: undefined,
      items: current.items.map(({ ratePaise: _rate, amountPaise: _amount, ...i }) => i),
    });
  await userEvent.click(print());
  await screen.findByText('This work order cannot be printed from your account.');
  expect(screen.queryByRole('article', { name: 'Work order' })).toBeNull();
  expect(window.print).not.toHaveBeenCalled();
});
it('does not print cached company details if their fresh check fails', async () => {
  await open();
  settingsReply = () => new HttpResponse(null, { status: 503 });
  await userEvent.click(print());
  await screen.findByRole('alert');
  expect(screen.queryByRole('article', { name: 'Work order' })).toBeNull();
  expect(window.print).not.toHaveBeenCalled();
  expect(reads).toBe(1);
  expect(settingsReads).toBe(1);
});
it('never prints after leaving while the fresh work order read is pending', async () => {
  await open();
  let release!: (value: Response) => void;
  reply = () =>
    new Promise<Response>((resolve) => {
      release = resolve;
    });
  await userEvent.click(print());
  await waitFor(() => expect(reads).toBe(1));
  view.unmount();
  await act(async () => {
    release(HttpResponse.json(current));
  });
  expect(window.print).not.toHaveBeenCalled();
});
it('guards same-turn repeated Print clicks with one current read and one print', async () => {
  await open();
  const button = print();
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
  expect(reads).toBe(1);
});
it('does not restore denied cached output after a later outage or remount', async () => {
  await open();
  reply = () => new HttpResponse(null, { status: 403 });
  await userEvent.click(print());
  await screen.findByRole('alert');
  reply = () => new HttpResponse(null, { status: 503 });
  await userEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
  await screen.findByRole('alert');
  view.unmount();
  mount(qc);
  await screen.findByRole('alert');
  expect(screen.queryByRole('article', { name: 'Work order' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
  expect(window.print).not.toHaveBeenCalled();
});
