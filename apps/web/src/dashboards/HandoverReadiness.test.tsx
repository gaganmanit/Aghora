import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import type { ReadinessGate, ReadinessRead } from './HandoverReadiness';

// Pass 10, 4.11: design 10, Handover readiness.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const g = (id: string, title: string, state: ReadinessGate['state'], detail: string, over: Partial<ReadinessGate> = {}): ReadinessGate => ({
  id, title, state, stateText: { done: 'Done', open: 'Open', cannot: 'Cannot check', not_started: 'Not yet', waiting: '—' }[state], detail, who: 'Manager', link: '/snags', actions: [], ...over,
});
const read = (asOf = '2026-12-24'): ReadinessRead => ({
  asOf, projectId: null, canAct: true, hasBookings: true,
  projects: [{
    projectId: PROJECT.id, code: PROJECT.code, name: PROJECT.name, type: 'turnkey', houseCount: 1,
    gates: [
      g('contractors', 'Contractors', 'open', '2 orders open; advance left ₹30,000', { projectLevel: true }),
      g('site_cleared', 'Site cleared', 'done', 'Nothing left on site', { projectLevel: true, who: 'Supervisor' }),
    ],
    houses: [{
      bookingId: 'b1', bookingNo: 'BK/26-27/0001', projectId: PROJECT.id, unitNo: 'Villa', clientName: 'Fictional Client A', promisedOn: '2027-06-30', promisedDays: 188,
      handover: null, handedOver: false, openChecks: 4,
      gates: [
        g('site_work', 'Site work', 'done', 'Stages recorded done 7 of 7'),
        g('snags', 'Snags', 'open', '6 open, 2 overdue (oldest 9 days)', { daysLate: 9 }),
        g('client_money', 'Client money', 'open', 'Due now ₹3,10,000; not demanded ₹8,85,000. Final account: not signed', { who: 'Accountant', actions: [{ label: 'Raise demand', link: '/bookings/b1' }], daysLate: 0 }),
        g('papers', 'Papers', 'cannot', 'Cannot check: this part could not be read. Retry.', { who: null, link: null }),
        g('handover', 'Handover', 'not_started', 'No certificate drafted', { link: '/handover/new' }),
        g('after_handover', 'After handover', 'waiting', 'Starts at handover', { who: null, link: null }),
      ],
    }],
  }],
  doFirst: [{ label: 'Snag SNG-014 · bathroom leak · 9 days late', daysLate: 9, link: '/snags/s1' }],
  afterHandover: [],
  datesAhead: [{ label: 'TDS statement', dueOn: '2027-01-31', link: '/escalations#due-dates' }, { label: 'Year end', dueOn: '2027-03-31', link: '/' }],
});

let me: SessionUser, body: ReadinessRead, status: number, reads: number;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  body = read();
  status = 200;
  reads = 0;
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: 'handover-readiness', companyDefault: 'classic', effective: 'handover-readiness' })),
    http.get('/api/dashboard/handover-readiness', () => {
      reads++;
      if (status !== 200) return HttpResponse.json({ code: 'FORBIDDEN', message: 'You do not have permission to do this' }, { status });
      return HttpResponse.json(body);
    }),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: 'Nothing pending' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
  );
});

describe('Handover readiness', () => {
  it('390 px: open gates first, no sideways scroll', async () => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    me = user('owner');
    const { container } = renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Handover readiness' })).toBeTruthy();
    const checks = within(await screen.findByRole('list', { name: 'Checks for Villa' }));
    const titles = checks.getAllByRole('listitem').map((r) => r.getAttribute('aria-label')).filter(Boolean);
    expect(titles.slice(0, 2)).toEqual(['Snags', 'Client money']);
    expect(titles).not.toContain('Site work');
    expect(screen.getByText('Done: Site work')).toBeTruthy();
    expect(screen.getByText('4 of 6 checks open')).toBeTruthy();
    expect(screen.getByText('Promised 30 Jun 2027 (188 days)')).toBeTruthy();
    // The failed gate says so, with Retry.
    const papers = within(checks.getByRole('listitem', { name: 'Papers' }));
    expect(papers.getByText('Cannot check')).toBeTruthy();
    expect(papers.getByRole('button', { name: 'Retry' })).toBeTruthy();
    // One column: no table and nothing that scrolls sideways.
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('.overflow-x-auto, [style*="min-width"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Raise demand' }).getAttribute('href')).toBe('/bookings/b1');
    expect(screen.getByText('Snag SNG-014 · bathroom leak · 9 days late')).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('IST midnight rolls the day', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-24T18:29:00Z') });
    me = user('accountant');
    renderApp('/');
    expect(await screen.findByText(/24 Dec 2026 · what stands/)).toBeTruthy();
    const before = reads;
    body = read('2026-12-25');
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(await screen.findByText(/25 Dec 2026 · what stands/)).toBeTruthy();
  });

  it('a manager sees the figures with no demand button', async () => {
    me = user('manager');
    body = { ...read(), canAct: false, projects: read().projects.map((p) => ({ ...p, houses: p.houses.map((h) => ({ ...h, gates: h.gates.map((x) => ({ ...x, actions: [] })) })) })) };
    renderApp('/');
    expect(await screen.findByText(/Due now ₹3,10,000/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Raise demand' })).toBeNull();
  });

  it('a supervisor is told the dashboard is for the office', async () => {
    me = { ...user('supervisor'), projectIds: [PROJECT.id] };
    status = 403;
    const { container } = renderApp('/');
    expect(await screen.findByText('This dashboard is for the office.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Choose another dashboard' }).getAttribute('href')).toBe('/account');
    expect(container.textContent).not.toContain('₹');
  });

  it('no booking: no house to hand over yet, with no zero tiles', async () => {
    me = user('owner');
    body = { ...read(), hasBookings: false, projects: [], doFirst: [] };
    renderApp('/');
    expect(await screen.findByText('No house to hand over yet.')).toBeTruthy();
    expect(screen.queryByText(/0 of 6/)).toBeNull();
    expect(screen.queryByText('Do first')).toBeNull();
  });

  it('a handed-over house folds the gates and opens After handover', async () => {
    me = user('owner');
    const r = read();
    const h = r.projects[0]!.houses[0]!;
    r.projects[0]!.houses[0] = {
      ...h, handedOver: true, handover: { id: 'h1', status: 'posted', docNo: 'HC/26-27/0001', handoverDate: '2026-01-10', dlpMonths: 60, dlpEndsOn: '2031-01-09' },
      gates: h.gates.map((x) => (x.id === 'after_handover' ? { ...x, state: 'open', stateText: 'Open', detail: 'Defect period: 1477 days left, 1 ticket open, 1 overdue' } : x)),
    };
    r.afterHandover = [{ bookingId: 'b1', bookingNo: 'BK/26-27/0001', unit: 'Villa', dlpEndsOn: '2031-01-09', daysLeft: 1477, open: 1, overdue: 1 }];
    body = r;
    renderApp('/');
    expect(await screen.findByText(/Handed over 10 Jan 2026/)).toBeTruthy();
    expect(screen.getByText('Defect period: 1477 days left, 1 ticket open, 1 overdue')).toBeTruthy();
    expect(screen.queryByRole('listitem', { name: 'Snags' })).toBeNull();
  });
});
