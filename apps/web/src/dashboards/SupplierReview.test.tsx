import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../api';
import { ME_KEY } from '../auth';
import { makeRouter } from '../router';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp, testQueryClient } from '../test-utils';

const server = setupServer();
const path = '/api/dashboard/supplier-review';
const asOf = '2026-12-13';
const first = {
  id: 'p',
  partyId: 'a',
  partyName: 'Example stone',
  docNo: 'AA-17',
  projectName: 'North site',
  projectId: 'north',
  date: '2026-12-01',
  dueDate: '2026-12-12',
  outstandingPaise: 5025,
};
const bills = [
  first,
  { ...first, id: 'q', docNo: 'AB-18', projectName: 'West site', projectId: 'west', dueDate: asOf, outstandingPaise: 12000 },
  {
    ...first,
    id: 'r',
    docNo: 'BC-19',
    partyId: 'b',
    partyName: 'Example paints',
    projectId: null,
    projectName: null,
    dueDate: '2026-12-14',
    outstandingPaise: 40000,
  },
];
const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
let reads = 0;
beforeAll(() => server.listen());
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  reads = 0;
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () =>
      HttpResponse.json({ effective: 'supplier-review', companyDefault: 'supplier-review', userDesign: null }),
    ),
    http.get(path, () => {
      reads++;
      return HttpResponse.json({ asOf, bills });
    }),
  );
});
it('retains all earlier choices and shows the new company design and preview in Settings', async () => {
  renderApp('/settings');
  const card = await screen.findByRole('listitem', { name: 'Supplier review design' });
  expect(within(card).getByText('Pass 5')).toBeTruthy();
  expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=supplier-review');
  for (const name of ['Classic', 'Procurement control', 'Project performance', 'Sales follow-up', 'Site quality and handover'])
    expect(screen.getByRole('listitem', { name: name + ' design' })).toBeTruthy();
});
it('reconciles the amount in each due group to its supplier bills and scopes the same data to a site', async () => {
  renderApp('/');
  const all = await screen.findByRole('button', { name: 'All bills 3' });
  expect(all.textContent).toContain('₹570.25');
  expect(screen.getByRole('button', { name: 'Overdue 1' }).textContent).toContain('₹50.25');
  expect(screen.getByRole('button', { name: 'Due today 1' }).textContent).toContain('₹120.00');
  expect(screen.getByRole('button', { name: 'Upcoming 1' }).textContent).toContain('₹400.00');
  await click('Due today 1');
  expect((await screen.findByRole('link', { name: 'AB-18' })).getAttribute('href')).toBe('/bills/q');
  await waitFor(() => expect(screen.queryByText('AA-17')).toBeNull());
  await userEvent.selectOptions(screen.getByLabelText('Bill project'), 'north');
  await screen.findByRole('button', { name: 'Due today 0' });
  await click('All bills 1');
  await screen.findByRole('link', { name: 'AA-17' });
  expect(screen.queryByText('AB-18')).toBeNull();
  expect(reads).toBe(1);
});
it('totals every bill before pagination and filters by supplier', async () => {
  server.use(
    http.get(path, () =>
      HttpResponse.json({
        asOf,
        bills: [...Array.from({ length: 17 }, (_, i) => ({ ...first, id: String(i), docNo: 'B-' + i })), bills[2]],
      }),
    ),
  );
  renderApp('/');
  expect((await screen.findByRole('button', { name: 'All bills 18' })).textContent).toContain('₹1,254.25');
  await click('Next');
  await screen.findByText('B-16');
  await userEvent.selectOptions(screen.getByLabelText('Supplier'), 'b');
  await screen.findByRole('button', { name: 'All bills 1' });
  expect(screen.queryByText('B-16')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
});
it('hides old balances after a failed refresh and only reports empty after a successful read', async () => {
  renderApp('/');
  await screen.findByText('AA-17');
  server.use(http.get(path, () => HttpResponse.json({ code: 'UNAVAILABLE', message: 'Temporarily unavailable' }, { status: 503 })));
  await click('Refresh bills');
  await screen.findByText('Supplier balances unavailable');
  expect(screen.queryByText('AA-17')).toBeNull();
  expect(screen.queryByText('No open supplier bills')).toBeNull();
  server.use(http.get(path, () => HttpResponse.json({ asOf, bills: [] })));
  await click('Refresh bills');
  await screen.findByText('No open supplier bills');
});
it('closes a vanished site scope instead of showing other sites', async () => {
  renderApp('/?billSite=north');
  await screen.findByText('AA-17');
  server.use(http.get(path, () => HttpResponse.json({ asOf, bills: bills.slice(1) })));
  await click('Refresh bills');
  await screen.findByText('Selection unavailable');
  expect(screen.queryByText('AB-18')).toBeNull();
  await click('Clear filters');
  await screen.findByText('AB-18');
});
it('never requests the company supplier balances for a supervisor', async () => {
  server.use(http.get('/api/me', () => HttpResponse.json(user('supervisor'))));
  renderApp('/');
  await screen.findByText('Supplier balances require report access.');
  expect(reads).toBe(0);
});
it('removes cached amounts immediately on role loss', async () => {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, user('owner'));
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/'] }));
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByText('AA-17');
  server.use(http.get('/api/me', () => HttpResponse.json(user('supervisor'))));
  await act(async () => {
    qc.setQueryData(ME_KEY, user('supervisor'));
  });
  await screen.findByText('Supplier balances require report access.');
  expect(screen.queryByText('AA-17')).toBeNull();
  expect(reads).toBe(1);
});

it('distinguishes a cancelled bill whose reversal is still pending', async () => {
  server.use(http.get(path, () => HttpResponse.json({ asOf, bills: [{ ...first, reversalDate: '2026-12-14' }] })));
  renderApp('/');
  await screen.findByText('Cancelled · reverses 14 Dec 2026');
  expect(screen.getByRole('link', { name: 'AA-17' }).getAttribute('href')).toBe('/bills/p');
});
