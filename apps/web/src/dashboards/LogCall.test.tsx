import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import type { CollectionDemand, CollectionsRead } from './Collections';

/** Pass 13, 2.4 (research B2): Log call on an overdue demand, and its promise on the row. Fictional names and figures. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const demand = (over: Partial<CollectionDemand> = {}): CollectionDemand => ({
  bookingId: 'b1', bookingNo: 'BK/26-27/0012', projectId: PROJECT.id, projectCode: PROJECT.code, clientPartyId: 'c1', clientName: 'Fictional Buyer A', phone: '9876543210',
  kind: 'stage', name: 'Plinth', invoiceId: 'i1', docNo: 'SI/26-27/0007', dueDate: '2026-12-24', amountPaise: 5_310_000, unpaidPaise: 5_310_000, daysLate: 4, lastCall: null, ...over,
});
const read = (rows: CollectionDemand[]): CollectionsRead => ({
  asOf: '2026-12-28', projectId: null, hasBookings: true, canDemand: true,
  totals: { overduePaise: 5_310_000, overdueBuyers: 1, dueIn30Paise: 0, collectedThisMonthPaise: 0, collectedTdsThisMonthPaise: 0, readyCount: 0, unpostedCount: 0 },
  overdue: rows, dueSoon: [], monthDues: null,
  collected: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, paise: 0, tdsPaise: 0 })),
  ready: [], unposted: [], projects: [],
  aging: { d0_30: 5_310_000, d31_60: 0, d61_90: 0, d90_plus: 0, totalPaise: 5_310_000, unappliedPaise: 0, advancePaise: 0 },
});

let rows: CollectionDemand[];
let posts: Array<Record<string, unknown>>;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  rows = [demand()];
  posts = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: 'collections', companyDefault: 'classic', effective: 'collections' })),
    http.get('/api/dashboard/collections', () => HttpResponse.json(read(rows))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.post('/api/sales-invoices/i1/collection-notes', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posts.push(body);
      const call = { id: 'n1', note: body.note, on: '2026-12-28', byName: 'Asha', promisedOn: body.promisedOn, promisedPaise: body.promisedPaise, nextCallOn: body.nextCallOn };
      rows = [demand({ lastCall: call as CollectionDemand['lastCall'] })];
      return HttpResponse.json(call, { status: 201 });
    }),
  );
});

describe('Log call (Pass 13, 2.4)', () => {
  it('at 390 px: a promise above the unpaid amount is said once; a promise of ₹50,000 by 5 January shows on the row', async () => {
    const { container } = renderApp('/');
    const overdue = await screen.findByRole('region', { name: 'Overdue demands' });
    await userEvent.click(within(overdue).getByRole('button', { name: 'Log call with Fictional Buyer A on SI/26-27/0007' }));
    const sheet = await screen.findByRole('dialog', { name: 'Log call' });
    const s = within(sheet);
    await userEvent.type(s.getByRole('textbox', { name: 'What was said' }), 'Says the bank loan comes on 3 January.');
    await userEvent.type(s.getByLabelText('Promised by (optional)'), '2027-01-05');
    await userEvent.type(s.getByRole('textbox', { name: 'Amount promised (optional)' }), '60000');
    expect(s.getByText('More than the ₹53,100 unpaid')).toBeTruthy();
    expect((s.getByRole('button', { name: 'Save call' }) as HTMLButtonElement).disabled).toBe(true);
    expectEachMessageOnce(container);
    await userEvent.clear(s.getByRole('textbox', { name: 'Amount promised (optional)' }));
    await userEvent.type(s.getByRole('textbox', { name: 'Amount promised (optional)' }), '50000');
    await userEvent.click(s.getByRole('button', { name: 'Save call' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ note: 'Says the bank loan comes on 3 January.', promisedOn: '2027-01-05', promisedPaise: 5_000_000, nextCallOn: null, requestId: expect.any(String) });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Log call' })).toBeNull());
    const row = within(await screen.findByRole('region', { name: 'Overdue demands' }));
    expect(await row.findByText('Promised ₹50,000 by 5 Jan.')).toBeTruthy();
    expect(row.getByText(/Says the bank loan comes on 3 January/)).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a row with no promise shows the last call only', async () => {
    rows = [demand({ lastCall: { id: 'n0', note: 'Not reachable; left a message.', on: '2026-12-27', byName: 'Asha', promisedOn: null, promisedPaise: null, nextCallOn: '2026-12-30' } })];
    renderApp('/');
    const overdue = within(await screen.findByRole('region', { name: 'Overdue demands' }));
    expect(overdue.getByText(/Not reachable; left a message\./).textContent).toContain('Next call 30 Dec 2026.');
    expect(overdue.queryByText(/Promised/)).toBeNull();
  });
});
