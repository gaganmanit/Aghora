import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp } from '../test-utils';

const server = setupServer();
const asOf = '2026-12-13';
const totals = {
  asOf,
  leads: { byStage: { new: 0, contacted: 0, site_visit: 0, quoted: 2, negotiation: 1, won: 1, lost: 3 }, open: 3, total: 7 },
  conversionBps: 2500,
  quotes: { sentOpen: 2, sentOpenValuePaise: 12000000, won: 1, wonValuePaise: 6000000 },
  bookings: { thisMonth: 1, thisMonthValuePaise: 6200000 },
  receivables: { totalPaise: 550000 },
};
const first = {
  id: 't1',
  leadId: 'a1',
  leadNo: 'L-01',
  leadName: 'Sample household',
  purpose: 'Review plan',
  stage: 'quoted',
  dueDate: '2026-12-12',
  assignedName: 'Example staff',
};
const second = { ...first, id: 't2', purpose: 'Confirm visit', dueDate: asOf };
const queue = { asOf, page: 1, pageSize: 6, total: 2, leadCount: 1, overdue: 1, dueToday: 1, rows: [first, second] };
const path = '/api/sales/follow-up-queue';
const summary = '/api/sales/summary';
let reads: string[];
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  reads = [];
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () =>
      HttpResponse.json({ effective: 'sales-follow-up', companyDefault: 'classic', userDesign: 'sales-follow-up' }),
    ),
    http.get(summary, () => {
      reads.push('summary');
      return HttpResponse.json(totals);
    }),
    http.get(path, ({ request }) => {
      const params = new URL(request.url).searchParams;
      reads.push(params.toString());
      if (params.get('scope') === 'mine') return HttpResponse.json({ ...queue, rows: [], total: 0, leadCount: 0, dueToday: 0, overdue: 0 });
      return HttpResponse.json(params.get('due') === 'today' ? { ...queue, total: 1, rows: [second] } : queue);
    }),
  );
});

it('keeps the fourth dashboard alongside all earlier choices', async () => {
  renderApp('/settings');
  const card = await screen.findByRole('listitem', { name: 'Sales follow-up design' });
  expect(within(card).getByText('Pass 3')).toBeTruthy();
  expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=sales-follow-up');
  for (const name of ['Classic', 'Procurement control', 'Project performance'])
    expect(screen.getByRole('listitem', { name: name + ' design' })).toBeTruthy();
});
it('shows tasks, distinct leads, lead outcomes and separate monetary bases with source links', async () => {
  renderApp('/');
  expect(await screen.findByText('2 tasks · 1 lead')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Quoted 2' }).getAttribute('href')).toBe('/leads?tab=quoted');
  expect(screen.getAllByRole('link', { name: /Sample household/ })[0]!.getAttribute('href')).toBe('/leads/a1');
  expect(screen.getByText('1 won · 3 lost')).toBeTruthy();
  expect(screen.getByText('25%')).toBeTruthy();
  expect(screen.getByText('₹1,20,000.00')).toBeTruthy();
  expect(screen.getByText(/Smart estimate/)).toBeTruthy();
  expect(screen.getAllByText(/incl. GST/)).toHaveLength(2);
  expect(screen.getByText(/before GST/)).toBeTruthy();
  expect(screen.getByText('₹60,000.00')).toBeTruthy();
  expect(screen.getByText('₹62,000.00')).toBeTruthy();
  expect(screen.getByText('₹5,500.00')).toBeTruthy();
});
it('filters the queue without relabelling office totals or reusing another scope', async () => {
  const u = userEvent.setup();
  renderApp('/?design=sales-follow-up&due=today');
  expect(await screen.findByText('Confirm visit')).toBeTruthy();
  expect(screen.queryByText('Review plan')).toBeNull();
  await u.selectOptions(screen.getByLabelText('Task owner'), 'mine');
  expect(await screen.findByText('No follow-ups in this view')).toBeTruthy();
  expect(reads.some((q) => q.includes('scope=mine') && q.includes('due=today'))).toBe(true);
  expect(screen.queryByText('Confirm visit')).toBeNull();
  expect(screen.getByText('Company totals')).toBeTruthy();
});
it('distinguishes no closed leads from a zero win rate and recovers after an interruption', async () => {
  const u = userEvent.setup();
  server.use(
    http.get(summary, () =>
      HttpResponse.json({
        ...totals,
        conversionBps: null,
        leads: { ...totals.leads, byStage: { ...totals.leads.byStage, won: 0, lost: 0 } },
      }),
    ),
    http.get(path, () => HttpResponse.json({ code: 'UNAVAILABLE', message: 'Queue unavailable' }, { status: 503 }), { once: true }),
  );
  renderApp('/');
  expect(await screen.findByText('Queue unavailable')).toBeTruthy();
  expect(screen.queryByText('No follow-ups in this view')).toBeNull();
  await u.click(screen.getByRole('button', { name: 'Retry sales dashboard' }));
  expect(await screen.findByText('No closed leads')).toBeTruthy();
  expect(screen.queryByText('0%')).toBeNull();
});
it('does not request sales data for site users', async () => {
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [] })),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/projects/:id/attendance', () => HttpResponse.json({ labourers: [] })),
  );
  renderApp('/?design=sales-follow-up');
  await screen.findByRole('heading', { name: /Welcome/ });
  expect(reads).toEqual([]);
});
it('removes previously loaded data when access changes and refreshes the role', async () => {
  const u = userEvent.setup();
  renderApp('/');
  await screen.findByText('Review plan');
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [] })),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/projects/:id/attendance', () => HttpResponse.json({ labourers: [] })),
    http.get(path, () => HttpResponse.json({ code: 'FORBIDDEN', message: 'Access changed' }, { status: 403 })),
  );
  await u.click(screen.getByRole('button', { name: 'Refresh sales' }));
  await waitFor(() => expect(screen.queryByText('Review plan')).toBeNull());
  await screen.findByRole('heading', { name: /Welcome/ });
  expect(screen.queryByText('₹1,20,000.00')).toBeNull();
});

it('schedules recurring IST midnight refreshes independently of data arrival and cancels them on unmount', async () => {
  const u = userEvent.setup();
  renderApp('/');
  await screen.findByText('Review plan');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-13T18:29:59.800Z'));
    const { scheduleSalesRollover } = await import('./SalesFollowUp');
    const tick = vi.fn();
    const cancel = scheduleSalesRollover(tick);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      expect(tick).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(86_400_000);
      });
      expect(tick).toHaveBeenCalledTimes(2);
    } finally {
      cancel();
    }
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(tick).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
  await u.click(screen.getByRole('button', { name: 'Refresh sales' }));
  expect(await screen.findByRole('link', { name: 'All quotations' })).toBeTruthy();
});
