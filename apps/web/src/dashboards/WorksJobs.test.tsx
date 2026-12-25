import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import type { WorksBoard, WorksBoardJob, WorksBoardOffice } from './WorksJobs';

// Pass 12, 4.9: design 12, Works jobs (docs/research/dashboards/pass-12.md). Fictional names and figures.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const ok = (paise: number, extra: object = {}) => ({ state: 'ok' as const, paise, text: null, ...extra });
const counter = (paise: number, jobs: number, leftOut = 0) => ({ paise, jobs, leftOut, leftOutText: leftOut ? `Leaves out ${leftOut} job${leftOut === 1 ? '' : 's'} it could not check` : null });
const job = (over: Partial<WorksBoardJob> = {}): WorksBoardJob => ({
  bookingId: 'b1', bookingNo: 'BK/26-27/0007', projectId: PROJECT.id, projectCode: 'JOB-0007', clientName: 'Mrs A. Sharma (fictional)',
  trades: ['painting', 'flooring_tiling'], tradesText: 'Painting, Flooring and tiling', supervisors: [{ id: 's1', name: 'Suresh (fictional)' }],
  status: 'running', statusLabel: 'Running', daysRunning: 6,
  quoted: ok(8_600_000), measured: ok(5_240_000, { pct: 61, note: null }), billed: ok(3_420_000, { pct: 40 }), received: ok(4_300_000),
  toCollect: ok(0), toBill: ok(1_820_000), labourDue: ok(900_000), cost: ok(2_100_000),
  margin: { ...ok(1_892_000, { pct: 22, text: 'estimate' }), kind: 'estimate' },
  next: { id: 'bill', label: 'Bill', link: '/bookings/b1/running-bill' }, link: '/jobs/b1/money',
  ...over,
});
const verma = (): WorksBoardJob => job({
  bookingId: 'b2', bookingNo: 'BK/26-27/0008', clientName: 'Mr R. Verma (fictional)', trades: ['brickwork'], tradesText: 'Brickwork', daysRunning: 2,
  quoted: ok(4_100_000), measured: { state: 'not_yet', paise: null, text: 'Not yet', pct: null, note: null }, billed: ok(2_050_000, { pct: 50 }), received: ok(0),
  toCollect: ok(2_419_000), toBill: ok(0), labourDue: { state: 'cannot', paise: null, text: 'Cannot check: this figure could not be read. Retry.' },
  margin: { state: 'cannot', paise: null, text: 'Cannot check: a line has no cost rate', kind: 'estimate' },
  next: { id: 'collect', label: 'Collect', link: '/bookings/b2' }, link: '/jobs/b2/money',
});
const office = (date = '2026-12-25'): WorksBoardOffice => ({
  view: 'office', date, title: 'Works jobs', jobs: [job(), verma()], waitingQuotations: 2, waitingText: '2 accepted works quotations wait to be booked',
  limits: ['Received includes tax the client deducted.'],
  counters: { running: { count: 2 }, toBill: counter(1_820_000, 1), toCollect: counter(2_419_000, 1), toPayLabour: counter(900_000, 1, 1) },
  empty: null,
});
const mine = (): WorksBoard => ({
  view: 'supervisor', date: '2026-12-25', title: 'My jobs', empty: null,
  jobs: [{
    bookingId: 'b1', bookingNo: 'BK/26-27/0007', projectId: PROJECT.id, projectCode: 'JOB-0007', clientName: 'Mrs A. Sharma (fictional)', trades: ['painting'], tradesText: 'Painting', statusLabel: 'Running',
    lines: [{ lineNo: 1, text: 'Interior paint 900 of 1,450 sq ft', over: false }, { lineNo: 2, text: 'Vitrified tile 180 of 320 sq ft', over: false }],
    buttons: [{ label: 'Measure', link: '/jobs/b1/measure' }, { label: 'Attendance', link: '/labour' }, { label: 'Report', link: `/dpr/new?projectId=${PROJECT.id}` }],
    link: '/jobs/b1',
  }],
});

let me: SessionUser, body: WorksBoard, reads: string[];
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  body = office();
  reads = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: 'works-jobs', companyDefault: 'classic', effective: 'works-jobs' })),
    http.get('/api/dashboard/works-jobs', ({ request }) => {
      reads.push(new URL(request.url).search);
      return HttpResponse.json(body);
    }),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: 'Nothing pending' })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
  );
});

const phone = () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
};

describe('Works jobs (design 12)', () => {
  it('390 px: one column, no sideways scroll', async () => {
    phone();
    me = user('owner');
    const { container } = renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Works jobs' })).toBeTruthy();
    const cards = within(await screen.findByRole('list', { name: 'Jobs' }));
    const sharma = within(cards.getByRole('listitem', { name: /Mrs A. Sharma/ }));
    expect(sharma.getByText('Measured 61% · Billed 40%')).toBeTruthy();
    expect(sharma.getByText('To collect ₹0 · Margin 22% est.')).toBeTruthy();
    expect(sharma.getByRole('link', { name: 'Next: Bill' }).getAttribute('href')).toBe('/bookings/b1/running-bill');
    // A card opens the job's money page.
    expect(sharma.getByRole('link', { name: /Mrs A. Sharma/ }).getAttribute('href')).toBe('/jobs/b1/money');
    // Counters as rows; the one that left a job out says so.
    const counters = within(screen.getByRole('list', { name: 'Counters' }));
    expect(counters.getByText('2 running')).toBeTruthy();
    expect(counters.getByText('Leaves out 1 job it could not check')).toBeTruthy();
    expect(screen.getByText('2 accepted works quotations wait to be booked')).toBeTruthy();
    // One column: no table and nothing that scrolls sideways.
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('.overflow-x-auto, [style*="min-width"]')).toBeNull();
    expectEachMessageOnce(container);
  });

  it('Not yet, never 0%', async () => {
    me = user('manager');
    const { container } = renderApp('/');
    const row = within(await screen.findByRole('row', { name: /Mr R. Verma/ }));
    expect(row.getByText('Not yet')).toBeTruthy();
    expect(row.queryByText(/^0%$/)).toBeNull();
    // A failed figure reads Cannot check with Retry in its cell.
    expect(row.getByRole('button', { name: 'Retry Labour due' })).toBeTruthy();
    const before = reads.length;
    await userEvent.click(row.getByRole('button', { name: 'Retry Labour due' }));
    await waitFor(() => expect(reads.length).toBeGreaterThan(before));
    expect(container.textContent).not.toMatch(/\b0%/);
    expectEachMessageOnce(container);
  });

  it('a filter chip removes with one tap', async () => {
    me = user('accountant');
    body = { ...office(), jobs: office().jobs.map(({ margin: _m, ...j }) => j) };
    renderApp('/');
    await screen.findByRole('row', { name: /Mrs A. Sharma/ });
    await userEvent.selectOptions(screen.getByLabelText('Trade'), 'painting');
    await waitFor(() => expect(reads.at(-1)).toBe('?trade=painting'));
    const chip = await screen.findByRole('button', { name: 'Remove filter Painting' });
    await userEvent.click(chip);
    await waitFor(() => expect(reads.at(-1)).toBe(''));
    expect(screen.queryByRole('button', { name: 'Remove filter Painting' })).toBeNull();
    // The accountant has no margin column.
    expect(screen.queryByRole('columnheader', { name: 'Margin' })).toBeNull();
  });

  it('IST midnight rolls the day', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-24T18:29:00Z') });
    me = user('owner');
    body = office('2026-12-24');
    renderApp('/');
    expect(await screen.findByText(/24 Dec 2026/)).toBeTruthy();
    const before = reads.length;
    body = office('2026-12-25');
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await waitFor(() => expect(reads.length).toBeGreaterThan(before));
    expect(await screen.findByText(/25 Dec 2026/)).toBeTruthy();
  });

  it('the supervisor sees My jobs with three buttons and no ₹', async () => {
    phone();
    me = { ...user('supervisor'), projectIds: [PROJECT.id] };
    body = mine();
    const { container } = renderApp('/');
    expect(await screen.findByRole('heading', { name: 'My jobs' })).toBeTruthy();
    const card = within(await screen.findByRole('listitem', { name: /Mrs A. Sharma/ }));
    expect(card.getByText('Interior paint 900 of 1,450 sq ft')).toBeTruthy();
    expect(card.getAllByRole('link').filter((l) => ['Measure', 'Attendance', 'Report'].includes(l.textContent ?? '')).map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Measure', '/jobs/b1/measure'],
      ['Attendance', '/labour'],
      ['Report', `/dpr/new?projectId=${PROJECT.id}`],
    ]);
    expect(container.textContent).not.toContain('₹');
    expectEachMessageOnce(container);
  });

  it('no jobs: the office gets a link to Quotations, the supervisor is told to ask the office', async () => {
    me = user('owner');
    body = { ...office(), jobs: [], waitingQuotations: 0, waitingText: null, empty: { text: 'No trade works jobs yet', link: '/quotations' } };
    renderApp('/');
    expect(await screen.findByText('No trade works jobs yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Quotations' }).getAttribute('href')).toBe('/quotations');
    expect(screen.queryByText(/^0%/)).toBeNull();
    cleanup();
    me = { ...user('supervisor'), projectIds: [] };
    body = { view: 'supervisor', date: '2026-12-25', title: 'My jobs', jobs: [], empty: { text: 'No trade works jobs yet', ask: 'Ask the office' } };
    renderApp('/');
    expect(await screen.findByText('Ask the office')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Quotations' })).toBeNull();
  });

  it('a failed read clears the figures', async () => {
    me = user('owner');
    server.use(http.get('/api/dashboard/works-jobs', () => HttpResponse.json({ code: 'INTERNAL', message: 'Something went wrong on our side. Try again.' }, { status: 500 })));
    const { container } = renderApp('/');
    expect(await screen.findByText('Works jobs could not load')).toBeTruthy();
    expect(container.textContent).not.toContain('₹');
    expectEachMessageOnce(container);
  });
});
