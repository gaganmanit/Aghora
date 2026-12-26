import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { WorksJobRow } from '../works/WorksJobsList';
import type { BookingRow } from './types';

/** Pass 12, 4.8 (U11): a trade works booking on a phone, and the Trade works list by status. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const WORKS_ID = newId();
const row = (p: Partial<BookingRow>): BookingRow => ({
  id: newId(), bookingNo: 'BK/26-27/00004', kind: 'turnkey', stage: 'booked', projectId: PROJECT.id, projectCode: 'WORKS-1', projectName: 'Fictional repaint',
  unitId: null, unitNo: null, unitType: null, tier: null, clientPartyId: newId(), clientName: 'Mrs N. Saxena (fictional)', clientPhone: null,
  channelPartnerName: null, bookingDate: '2026-12-20', holdUntil: null, agreementDate: '2026-12-20', agreementValuePaise: 25_000_000, gstBps: 1800,
  registeredOn: null, demandedPaise: 0, receivedPaise: 0, createdAt: '2026-12-20T05:00:00.000Z', ...p,
});
const job: WorksJobRow = {
  bookingId: WORKS_ID, bookingNo: 'BK/26-27/00004', projectId: PROJECT.id, projectCode: 'WORKS-1', projectName: 'Fictional repaint', clientName: 'Mrs N. Saxena (fictional)',
  trades: ['painting', 'flooring_tiling'], supervisors: [{ id: newId(), name: 'Suresh (fictional)' }], status: 'finished_not_billed', statusLabel: 'Finished, not billed',
  daysRunning: 12, firstWorkedOn: '2026-12-14', quotedPaise: 1_200_000, measuredPaise: 1_200_000, billedPaise: 708_000, receivedPaise: 500_000, toCollectPaise: 208_000,
};
let asked: string[];

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  asked = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/sales/summary', () => HttpResponse.json({ code: 'STOP', message: 'Not needed in this test.' }, { status: 404 })),
    http.get('/api/bookings', () =>
      HttpResponse.json([
        row({ id: WORKS_ID, quotationKind: 'works', works: true }),
        row({ id: newId(), bookingNo: 'BK/26-27/00005', tier: 'premium', quotationKind: 'turnkey', works: false, clientName: 'Mr T. House (fictional)' }),
      ]),
    ),
    http.get('/api/works-jobs', ({ request }) => {
      asked.push(new URL(request.url).search);
      return HttpResponse.json([job]);
    }),
  );
});

it('the card says Trade works', async () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  renderApp('/bookings');
  const name = await screen.findByText('Mrs N. Saxena (fictional)');
  const card = name.closest('li, [role=button], a, div.space-y-2') as HTMLElement;
  expect(card.textContent).toContain('BK/26-27/00004 · Trade works');
  expect(card.textContent).not.toContain('Turnkey');
  expect(screen.getByText('BK/26-27/00005 · Turnkey')).toBeTruthy();
});

it('the status filter appears for Trade works', async () => {
  const { container } = renderApp('/bookings');
  await screen.findByText('Mrs N. Saxena (fictional)');
  expect(screen.queryByLabelText('Job status')).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText('Kind'), 'works');
  const status = await screen.findByLabelText('Job status');
  const jobs = await screen.findByRole('list', { name: 'Trade works jobs' });
  const item = within(jobs).getAllByRole('listitem')[0]!;
  expect(item.textContent).toContain('Finished, not billed');
  expect(item.textContent).toContain('Painting, Flooring and tiling');
  expect(item.textContent).toContain('12 days running');
  expect(item.textContent).toMatch(/To collect\s*₹2,080\.00/);
  expect(asked).toEqual(['']);
  await userEvent.selectOptions(status, 'running');
  await screen.findByRole('list', { name: 'Trade works jobs' });
  expect(asked).toContain('?status=running');
  expectEachMessageOnce(container);
});

it('Works jobs in Sales opens the trade works jobs by status (4.10)', async () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  const { container } = renderApp('/works-jobs');
  expect(await screen.findByRole('heading', { name: 'Works jobs' })).toBeTruthy();
  const jobs = await screen.findByRole('list', { name: 'Trade works jobs' });
  expect(within(jobs).getAllByRole('listitem')[0]!.textContent).toContain('Finished, not billed');
  expect((screen.getByLabelText('Kind') as HTMLSelectElement).value).toBe('works');
  expect(container.querySelector('.overflow-x-auto, [style*="min-width"]')).toBeNull();
  expectEachMessageOnce(container);
});
