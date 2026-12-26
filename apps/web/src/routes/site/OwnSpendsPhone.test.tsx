import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { queueEntry } from '../../offline/outbox';
import { PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp, useFakeOutbox } from '../../test-utils';

// Pass 13, 1.8: the supervisor's phone at 390 px: the outbox bar with two entries over the
// "Paid from my own UPI" page. Fictional names.
const server = setupServer();
const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
beforeEach(async () => {
  await useFakeOutbox();
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  // No signal: the outbox keeps its entries.
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/own-spends', () =>
      HttpResponse.json({
        owedPaise: 45_000,
        waitingPaise: 12_000,
        rows: [
          { id: 'e1', docNo: 'SC/26-27/00041', date: '2026-12-20', projectCode: 'P001', headName: 'Hardware', amountPaise: 45_000, upiRef: '612345678901', note: 'Binding wire', userId: supervisor.id, userName: 'Fictional Ravi', repayment: null },
        ],
      })),
    http.post('/api/dpr', () => HttpResponse.error()),
    http.post('/api/site-cash', () => HttpResponse.error()),
  );
});

const draft = (kind: 'dpr' | 'site_cash', label: string) => ({
  userId: supervisor.id,
  kind,
  label,
  summary: [label],
  createPath: kind === 'dpr' ? '/api/dpr' : '/api/site-cash',
  body: { requestId: crypto.randomUUID() },
  docType: kind === 'dpr' ? ('dpr' as const) : ('site_cash' as const),
  files: [],
  submitPath: null,
  openPath: kind === 'dpr' ? '/site/dpr/:id' : '/site-cash/:id',
});

it('at 390 px the outbox bar shows two entries over the own-UPI page, each said once', async () => {
  await queueEntry(draft('dpr', 'Daily report, P001, 26 Dec 2026'));
  await queueEntry(draft('site_cash', 'Site spend ₹450, P001'));
  const { container } = renderApp('/site-cash/own-spends');
  expect(await screen.findByRole('heading', { name: 'Paid from my own UPI' })).toBeTruthy();
  const bar = await screen.findByRole('region', { name: 'Waiting to send' });
  const count = within(bar).getByRole('button', { name: /2 entries waiting/ });
  await userEvent.click(count);
  expect(within(bar).getByText('Daily report, P001, 26 Dec 2026')).toBeTruthy();
  expect(within(bar).getByText('Site spend ₹450, P001')).toBeTruthy();
  expect(screen.getByText('Owed to you')).toBeTruthy();
  expect(screen.getAllByText('₹450')).toHaveLength(2);
  expect(screen.getByText(/UTR 612345678901/)).toBeTruthy();
  expectEachMessageOnce(container);
});
