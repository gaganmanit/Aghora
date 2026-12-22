import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp, testQueryClient } from '../test-utils';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { makeRouter } from '../router';

const server = setupServer();
const second = { ...PROJECT, id: '00000000-0000-4000-8000-000000000099', code: 'TK-02', name: 'Second residence' };
const row = (p: typeof PROJECT, budget: number, actual: number, revenue: number) => ({
  projectId: p.id,
  projectCode: p.code,
  projectName: p.name,
  status: 'active',
  hasBudget: budget > 0,
  budgetPaise: budget,
  actualPaise: actual,
  revenuePaise: revenue,
  heads: [{ head: 'material', budgetPaise: budget, actualPaise: actual }],
  budgetUpdatedAt: null,
});
const budgets = [row(PROJECT, 10000000, 11000000, 14000000), row(second, 0, 2000000, 0)];
let requests: URL[] = [];
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  requests = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT, second])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () =>
      HttpResponse.json({ effective: 'project-performance', companyDefault: 'classic', userDesign: 'project-performance' }),
    ),
    http.get('/api/analytics', ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      return HttpResponse.json({
        today: '2026-12-12',
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        budgets: url.searchParams.has('projectId') ? budgets.filter((p) => p.projectId === url.searchParams.get('projectId')) : budgets,
      });
    }),
    http.get('/api/bookings', () =>
      HttpResponse.json([
        { id: 'b1', bookingNo: 'BK/26-27/00001', kind: 'turnkey', stage: 'pre_booking', projectId: PROJECT.id, clientName: 'Fictional client' },
      ]),
    ),
  );
});
it('shows real budget overruns and missing budgets, with filtered project drilldowns', async () => {
  const u = userEvent.setup();
  renderApp('/');
  expect(await screen.findByRole('heading', { name: 'Project performance' })).toBeTruthy();
  expect(await screen.findByText('₹1,30,000.00')).toBeTruthy();
  const health = screen.getByRole('region', { name: 'Project comparison' });
  expect(within(health).getAllByText('Budget not set').length).toBeGreaterThan(0);
  expect(within(health).getByText(/₹10,000.00 over budget/)).toBeTruthy();
  await u.selectOptions(screen.getByLabelText('Project'), PROJECT.id);
  await waitFor(() => expect(requests.at(-1)?.searchParams.get('projectId')).toBe(PROJECT.id));
  const link = await screen.findByRole('link', { name: 'Open project analysis' });
  expect(link.getAttribute('href')).toContain('projectId=' + PROJECT.id);
  expect(link.getAttribute('href')).toContain('to=');
  expect(await screen.findByRole('link', { name: /BK\/26-27\/00001/ })).toBeTruthy();
});
it('shows committed cost and the expected margin against the booking', async () => {
  budgets[0] = { ...budgets[0]!, committedMaterialPaise: 2_280_000, committedSubcontractPaise: 3_600_000, projectedCostPaise: 16_880_000, contractValuePaise: 300_000_000, expectedMarginPaise: 283_120_000 } as (typeof budgets)[number];
  try {
    renderApp('/');
    const comparison = await screen.findByRole('region', { name: 'Project comparison' });
    const outlook = (await within(comparison).findAllByRole('group', { name: 'Cost outlook' }))[0]!;
    expect(within(outlook).getByText('Committed').nextElementSibling?.textContent).toBe('₹58,800');
    expect(within(outlook).getByText('Expected margin').nextElementSibling?.textContent).toBe('₹28,31,200');
  } finally {
    budgets[0] = row(PROJECT, 10000000, 11000000, 14000000);
  }
});

it('shows retrieval failures without reporting zero cost', async () => {
  server.use(http.get('/api/analytics', () => HttpResponse.json({ code: 'OFFLINE', message: 'Analysis unavailable' }, { status: 503 })));
  renderApp('/');
  expect(await screen.findByText('Analysis unavailable')).toBeTruthy();
  expect(screen.queryByText('₹0.00')).toBeNull();
});
it('keeps financial calls disabled for supervisors', async () => {
  let hits = 0;
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [] })),
    http.get('/api/analytics', () => {
      hits++;
      return HttpResponse.json({});
    }),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/projects/:id/attendance', () => HttpResponse.json({ labourers: [] })),
  );
  renderApp('/');
  await screen.findByRole('heading', { name: /Welcome/ });
  expect(hits).toBe(0);
  expect(screen.queryByText('Posted billing')).toBeNull();
});
it('retains the new design in Settings alongside the earlier designs', async () => {
  renderApp('/settings');
  const design = await screen.findByRole('listitem', { name: 'Project performance design' });
  expect(within(design).getByText('Pass 2')).toBeTruthy();
  expect(within(design).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=project-performance');
  expect(screen.getByRole('listitem', { name: 'Classic design' })).toBeTruthy();
  expect(screen.getByRole('listitem', { name: 'Procurement control design' })).toBeTruthy();
});

it('keeps project and dates when opening the supporting Analytics view', async () => {
  server.use(
    http.get('/api/analytics', ({ request }) => {
      requests.push(new URL(request.url));
      return HttpResponse.json({ code: 'UNAVAILABLE', message: 'Temporary analysis outage' }, { status: 503 });
    }),
  );
  renderApp('/analytics?projectId=' + PROJECT.id + '&from=2026-04-01&to=2026-10-31');
  await screen.findByText('Temporary analysis outage');
  expect(requests[0]?.searchParams.get('projectId')).toBe(PROJECT.id);
  expect(requests[0]?.searchParams.get('from')).toBe('2026-04-01');
  expect(requests[0]?.searchParams.get('to')).toBe('2026-10-31');
});
it('shows an empty portfolio without invented project status', async () => {
  server.use(
    http.get('/api/analytics', () => HttpResponse.json({ today: '2026-12-12', budgets: [] })),
    http.get('/api/bookings', () => HttpResponse.json([])),
  );
  renderApp('/');
  expect(await screen.findByText('No projects in this view')).toBeTruthy();
  expect(screen.getByText('Not set')).toBeTruthy();
  expect(screen.getByText('No turnkey pre-bookings are awaiting execution.')).toBeTruthy();
});

it('refreshes Analytics on query-only navigation and Back while retaining manual filters for unchanged parameters', async () => {
  const u = userEvent.setup();
  server.use(
    http.get('/api/analytics', ({ request }) => {
      requests.push(new URL(request.url));
      return HttpResponse.json({ code: 'UNAVAILABLE', message: 'Temporary analysis outage' }, { status: 503 });
    }),
  );
  const first = { projectId: PROJECT.id, from: '2026-04-01', to: '2026-10-31' };
  const next = { projectId: second.id, from: '2026-06-01', to: '2026-11-30' };
  const qc = testQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/analytics?' + new URLSearchParams(first)] });
  const router = makeRouter(qc, history);
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByText('Temporary analysis outage');
  await act(async () => {
    await router.navigate({ to: '/analytics', search: next as never });
  });
  await waitFor(() => expect(requests.at(-1)?.searchParams.get('projectId')).toBe(second.id));
  expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe(next.from);
  expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe(next.to);
  await u.selectOptions(screen.getByLabelText('Project'), PROJECT.id);
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-15' } });
  await waitFor(() => expect(requests.at(-1)?.searchParams.get('to')).toBe('2026-11-15'));
  await act(async () => {
    await router.navigate({ to: '/analytics', search: { ...next, detail: 'cost' } as never });
  });
  expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe(PROJECT.id);
  expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('2026-11-15');
  await act(async () => {
    history.back();
  });
  expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe(PROJECT.id);
  expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('2026-11-15');
  await act(async () => {
    history.back();
  });
  await waitFor(() => expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe(first.from));
  expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe(first.to);
  expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe(PROJECT.id);
});
