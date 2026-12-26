import { COLLECTIONS_MATCH_NOTE, COLLECTIONS_RERA_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import type { CollectionsRead } from './Collections';

// Pass 9, 4.9: design 9 "Collections" (docs/research/dashboards/pass-09.md).
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const demand = (over: Partial<CollectionsRead['overdue'][number]>): CollectionsRead['overdue'][number] => ({
  bookingId: 'b1', bookingNo: 'BK/26-27/0012', projectId: PROJECT.id, projectCode: PROJECT.code, clientPartyId: 'c1', clientName: 'Fictional Buyer A', phone: '9876543210',
  kind: 'stage', name: 'Roof slab', invoiceId: 'i1', docNo: 'SI/26-27/0007', dueDate: '2026-12-15', amountPaise: 5_00_000_00, unpaidPaise: 3_00_000_00, daysLate: 7, ...over,
});
const read = (over: Partial<CollectionsRead> = {}): CollectionsRead => ({
  asOf: '2026-12-22',
  projectId: null,
  hasBookings: true,
  canDemand: true,
  totals: { overduePaise: 10_00_000_00, overdueBuyers: 2, dueIn30Paise: 7_00_000_00, collectedThisMonthPaise: 12_00_000_00, collectedTdsThisMonthPaise: 12_000_00, readyCount: 1, unpostedCount: 1 },
  overdue: [
    demand({ bookingId: 'b2', bookingNo: 'BK/26-27/0009', clientPartyId: 'c2', clientName: 'Fictional Buyer B', phone: null, name: 'Plinth', dueDate: '2026-12-01', unpaidPaise: 7_00_000_00, daysLate: 21 }),
    demand({}),
  ],
  dueSoon: [demand({ bookingId: 'b2', bookingNo: 'BK/26-27/0009', clientName: 'Fictional Buyer B', phone: null, name: 'Slab', dueDate: '2026-12-22', unpaidPaise: 4_00_000_00, daysLate: 0 })],
  monthDues: { duePaise: 26_00_000_00, paidPaise: 12_00_000_00 },
  collected: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map((month, i) => ({ month, paise: i * 2_00_000_00, tdsPaise: 0 })),
  ready: [{ bookingId: 'b1', bookingNo: 'BK/26-27/0012', projectId: PROJECT.id, projectCode: PROJECT.code, clientPartyId: 'c1', clientName: 'Fictional Buyer A', stageId: 's4', lineNo: 4, stageName: 'Parapet', amountPaise: 2_00_000_00, gstPaise: 0, siteDoneOn: '2026-12-18', siteMilestones: null }],
  unposted: [{ bookingId: 'b1', bookingNo: 'BK/26-27/0012', clientName: 'Fictional Buyer A', name: 'Finishing', invoiceId: 'i9', docNo: null, totalPaise: 5_00_000_00, status: 'draft' }],
  projects: [
    { projectId: PROJECT.id, code: PROJECT.code, name: PROJECT.name, type: 'turnkey', units: { sold: 0, booked: 0, held: 0, available: 0 }, bookedValuePaise: 36_00_000_00, demandedPaise: 29_00_000_00, receivedPaise: 12_00_000_00, rera: null },
    { projectId: 'p2', code: 'P-DEV', name: 'Fictional Greens', type: 'development', units: { sold: 1, booked: 2, held: 0, available: 7 }, bookedValuePaise: 0, demandedPaise: 0, receivedPaise: 0, rera: { configured: false } },
  ],
  aging: { d0_30: 3_00_000_00, d31_60: 7_00_000_00, d61_90: 0, d90_plus: 0, totalPaise: 10_00_000_00, unappliedPaise: 0, advancePaise: 50_000_00 },
  ...over,
});

let me: SessionUser, body: CollectionsRead, status: number, urls: string[];
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  body = read();
  status = 200;
  urls = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: 'collections', companyDefault: 'classic', effective: 'collections' })),
    http.get('/api/dashboard/collections', ({ request }) => {
      urls.push(request.url);
      if (status !== 200) return HttpResponse.json({ code: 'FORBIDDEN', message: 'You do not have permission to do this' }, { status });
      return HttpResponse.json(body);
    }),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
  );
});

describe('Collections', () => {
  it('the accountant sees who owes, what is due, what came in and what to demand, with both limits', async () => {
    me = user('accountant');
    const { container } = renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Collections' })).toBeTruthy();
    const figures = within(await screen.findByRole('list', { name: 'Collections figures' }));
    expect(figures.getByText('₹10,00,000')).toBeTruthy();
    expect(figures.getByText('2 buyers')).toBeTruthy();
    expect(figures.getByText('Collected in Dec 2026')).toBeTruthy();
    const overdue = within(screen.getByRole('region', { name: 'Overdue demands' }));
    const rows = overdue.getAllByRole('listitem');
    expect(rows[0]!.textContent).toContain('Fictional Buyer B');
    expect(rows[0]!.textContent).toContain('21 days late');
    expect(within(rows[0]!).getByText('No phone number')).toBeTruthy();
    expect(within(rows[1]!).getByRole('button', { name: 'Remind on WhatsApp' })).toBeTruthy();
    expect(within(rows[1]!).getByRole('link', { name: 'Call' }).getAttribute('href')).toBe('tel:9876543210');
    const ready = within(screen.getByRole('region', { name: 'Ready to demand' }));
    expect(ready.getByText(COLLECTIONS_MATCH_NOTE)).toBeTruthy();
    expect(ready.getByRole('link', { name: /Raise demand/ }).getAttribute('href')).toBe('/bookings/b1');
    const unposted = within(screen.getByRole('region', { name: 'Demands not yet posted' }));
    expect(unposted.getByRole('link', { name: /Finishing/ }).getAttribute('href')).toBe('/invoices/i9');
    const projects = within(screen.getByRole('region', { name: 'Projects' }));
    expect(projects.getByText('Account not set')).toBeTruthy();
    expect(projects.getByText(COLLECTIONS_RERA_NOTE)).toBeTruthy();
    expect(screen.getByText('Of demands due in Dec 2026: 46% paid')).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a manager reads the same figures and may remind, but raises no demand', async () => {
    me = user('manager');
    body = read({ canDemand: false });
    renderApp('/');
    const ready = within(await screen.findByRole('region', { name: 'Ready to demand' }));
    expect(ready.queryByRole('link', { name: /Raise demand/ })).toBeNull();
    expect(ready.getByRole('link', { name: /Open/ })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Remind on WhatsApp' }).length).toBeGreaterThan(0);
  });

  it('a supervisor is told the dashboard is for the office', async () => {
    me = { ...user('supervisor'), projectIds: [PROJECT.id] };
    status = 403;
    renderApp('/');
    expect(await screen.findByText('This dashboard is for the office.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Choose another dashboard' }).getAttribute('href')).toBe('/account');
    expect(screen.queryByText('Fictional Buyer B')).toBeNull();
  });

  it('empty states say what is true, with no zero tiles', async () => {
    me = user('owner');
    body = read({ hasBookings: false, overdue: [], dueSoon: [], ready: [], unposted: [], monthDues: null, projects: [], totals: { ...read().totals, overduePaise: 0, overdueBuyers: 0, readyCount: 0, unpostedCount: 0 } });
    renderApp('/');
    expect(await screen.findByText('No bookings yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to Units' }).getAttribute('href')).toBe('/units');
    expect(screen.queryByRole('list', { name: 'Collections figures' })).toBeNull();
  });

  it('nothing overdue, nothing ready: the lists say so plainly', async () => {
    me = user('owner');
    body = read({ overdue: [], ready: [], totals: { ...read().totals, overduePaise: 0, overdueBuyers: 0, readyCount: 0 } });
    renderApp('/');
    expect(await screen.findByText('No demand is past its due date.')).toBeTruthy();
    expect(screen.getByText('No matching stage is recorded done.')).toBeTruthy();
  });

  it('the project filter reads one project', async () => {
    me = user('owner');
    renderApp('/');
    const select = await screen.findByLabelText('Project');
    await within(select).findByRole('option', { name: new RegExp(PROJECT.code) });
    await userEvent.selectOptions(select, PROJECT.id);
    await screen.findByRole('heading', { name: 'Collections' });
    await waitFor(() => expect(urls.some((u) => u.endsWith(`?projectId=${PROJECT.id}`))).toBe(true));
  });
});
