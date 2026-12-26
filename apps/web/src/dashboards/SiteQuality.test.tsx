import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { ME_KEY } from '../auth';
import { makeRouter } from '../router';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp, testQueryClient } from '../test-utils';

const server = setupServer();
const asOf = '2026-12-13';
const path = '/api/quality/worklist';
const projects = [{ id: 'north', code: 'NE', name: 'East garden' }, { id: 'south', code: 'SW', name: 'West villas' }];
const row = { projectId: 'north', kind: 'snag', critical: false, fixId: null, state: 'open', dueDate: asOf };
const items = [
  { ...row, id: 'a', title: 'Fit latch', critical: true },
  { ...row, id: 'b', title: 'Replace valve', dueDate: '2026-12-10', kind: 'ticket' },
  { ...row, id: 'c', title: 'Old failure', kind: 'inspection', dueDate: null },
  { ...row, id: 'd', title: 'Seal wet area', state: 'review', fixId: 'z', dueDate: '2026-12-09' },
  { ...row, id: 'e', title: 'Villa 09', projectId: 'south', kind: 'handover', state: 'review', dueDate: null },
  { ...row, id: 'f', title: 'Check grille', dueDate: '2026-12-17' },
];
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () =>
      HttpResponse.json({ effective: 'site-quality-handover', companyDefault: 'classic', userDesign: 'site-quality-handover' }),
    ),
    http.get(path, () => HttpResponse.json({ asOf, projects, items })),
  );
});
const button = (name: string) => screen.getByRole('button', { name });
const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

it('keeps all five designs available in Settings with a separate preview', async () => {
  renderApp('/settings');
  const card = await screen.findByRole('listitem', { name: 'Site quality and handover design' });
  expect(within(card).getByText('Pass 4')).toBeTruthy();
  expect(within(card).getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/?design=site-quality-handover');
  for (const name of ['Classic', 'Procurement control', 'Project performance', 'Sales follow-up'])
    expect(screen.getByRole('listitem', { name: name + ' design' })).toBeTruthy();
});

it('partitions sources by next action and links a pending repair once, independently of its old due date', async () => {
  const u = userEvent.setup();
  renderApp('/');
  await screen.findByText('Replace valve');
  expect(href('Replace valve')).toBe('/handover/tickets/b');
  expect(href('Fit latch')).toBe('/snags/a');
  expect(href('Old failure')).toBe('/quality/c');
  expect(href('Villa 09')).toBe('/handover/e');
  expect(href('Seal wet area')).toBe('/snags/d');
  expect(href('Review repair')).toBe('/snags/fixes/z');
  expect(screen.getByText(/Updated .* IST/)).toBeTruthy();
  for (const name of ['All 6', 'Overdue 1', 'Today 1', 'Upcoming 1', 'No date 1', 'Review 2']) expect(button(name)).toBeTruthy();
  await u.click(button('Review 2'));
  expect(await screen.findByText('2 of 6 records')).toBeTruthy();
  expect(screen.queryByText('Fit latch')).toBeNull();
  await u.selectOptions(screen.getByLabelText('Quality project'), 'north');
  expect(await screen.findByText('1 of 5 records')).toBeTruthy();
  expect(screen.queryByText('Villa 09')).toBeNull();
  expect(button('Review 1').getAttribute('aria-pressed')).toBe('true');
  await u.click(button('Today 1'));
  expect(await screen.findByText('Fit latch')).toBeTruthy();
  expect(screen.getByText('Critical')).toBeTruthy();
  expect(screen.queryByText('Seal wet area')).toBeNull();
});

it('keeps the selected scope on deep links and does not expand it to other sites after reassignment', async () => {
  const u = userEvent.setup();
  renderApp('/?design=site-quality-handover&site=north&action=overdue');
  await screen.findByText('Replace valve');
  expect(screen.queryByText('Fit latch')).toBeNull();
  server.use(http.get(path, () => HttpResponse.json({ asOf, projects: projects.slice(1), items: [items[4]] })));
  await u.click(button('Refresh quality'));
  await screen.findByText('Selected project unavailable');
  expect(screen.queryByText('Replace valve')).toBeNull();
  expect(screen.queryByText('Villa 09')).toBeNull();
  await u.click(button('View available projects'));
  expect(await screen.findByText('Villa 09')).toBeTruthy();
});

it('hides cached records after a failed refresh and displays zero only on a successful empty read', async () => {
  const u = userEvent.setup();
  renderApp('/');
  await screen.findByText('Fit latch');
  server.use(http.get(path, () => HttpResponse.json({ message: 'Worklist unavailable', code: 'DOWN' }, { status: 503 })));
  await u.click(button('Refresh quality'));
  await screen.findByText('Worklist unavailable');
  expect(screen.queryByText('Fit latch')).toBeNull();
  expect(screen.queryByText('No work in this view')).toBeNull();
  server.use(http.get(path, () => HttpResponse.json({ asOf, projects, items: [] })));
  await u.click(button('Retry quality dashboard'));
  await screen.findByText('No work in this view');
  expect(button('All 0')).toBeTruthy();
});

it('refreshes role and removes data when the account loses access', async () => {
  const u = userEvent.setup();
  renderApp('/');
  await screen.findByText('Fit latch');
  let meReads = 0;
  server.use(
    http.get('/api/me', () => { meReads++; return HttpResponse.json(user('owner')); }),
    http.get(path, () => HttpResponse.json({ message: 'Access changed', code: 'FORBIDDEN' }, { status: 403 })),
  );
  await u.click(button('Refresh quality'));
  await waitFor(() => expect(meReads).toBeGreaterThan(0));
  expect(screen.queryByText('Fit latch')).toBeNull();
});

function mountQualityReview(actor: SessionUser) {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, actor);
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/?design=site-quality-handover'] }));
  const view = render(<QueryClientProvider client={qc}><RouterProvider router={router}/></QueryClientProvider>);
  return { ...view, qc, router };
}

it('refreshes the mounted worklist at Indian midnight and changes today to overdue without a remount', async () => {
  const actor = user('owner');
  let date = asOf, reads = 0;
  server.use(http.get('/api/me', () => HttpResponse.json(actor)), http.get(path, () => {
    reads++; return HttpResponse.json({ asOf: date, projects, items: [items[0]] });
  }));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-13T18:29:00.000Z'));
  const timer = vi.spyOn(window, 'setTimeout');
  const view = mountQualityReview(actor);
  try {
    await screen.findByText('Fit latch');
    const midnight = timer.mock.calls.find(([, delay]) => delay === 60_500)?.[0];
    expect(button('Today 1')).toBeTruthy(); expect(reads).toBe(1); expect(midnight).toBeTypeOf('function');
    const heading = screen.getByRole('heading', { name: 'Site quality and handover' });
    date = '2026-12-14';
    vi.setSystemTime(new Date('2026-12-13T18:30:00.500Z'));
    await act(async () => { midnight!(undefined); });
    await waitFor(() => expect(reads).toBe(2));
    await screen.findByRole('button', { name: 'Overdue 1' });
    expect(button('Today 0')).toBeTruthy(); expect(screen.getByRole('heading', { name: 'Site quality and handover' })).toBe(heading);
    expect(href('Fit latch')).toBe('/snags/a');
  } finally { view.unmount(); timer.mockRestore(); vi.useRealTimers(); }
});

it('paginates every retained record beyond fifteen and resets the page when a project filter changes', async () => {
  const many = Array.from({ length: 17 }, (_, i) => ({ ...row, id: 'record-' + i,
    projectId: i === 16 ? 'south' : 'north', title: 'Example checkpoint ' + String(i + 1).padStart(2, '0') }));
  server.use(http.get(path, () => HttpResponse.json({ asOf, projects, items: many })));
  renderApp('/?design=site-quality-handover');
  await screen.findByRole('link', { name: 'Example checkpoint 01' });
  expect(screen.getAllByRole('link', { name: /^Example checkpoint/ })).toHaveLength(15);
  expect(screen.queryByRole('link', { name: 'Example checkpoint 16' })).toBeNull();
  expect((button('Previous') as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(button('Next'));
  await screen.findByRole('link', { name: 'Example checkpoint 17' });
  expect(screen.getAllByRole('link', { name: /^Example checkpoint/ })).toHaveLength(2);
  expect((button('Next') as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(button('Previous'));
  await screen.findByRole('link', { name: 'Example checkpoint 01' });
  await userEvent.click(button('Next'));
  await screen.findByRole('link', { name: 'Example checkpoint 17' });
  await userEvent.selectOptions(screen.getByLabelText('Quality project'), 'south');
  await screen.findByText('1 of 1 records');
  expect(screen.getAllByRole('link', { name: /^Example checkpoint/ })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
});

it.each(['account', 'role', 'assignment'] as const)('discards an older in-flight worklist after a current %s change', async change => {
  const opening = { ...user(change === 'assignment' ? 'supervisor' : 'owner'), projectIds: ['north', 'south'] };
  const current = { ...opening, id: change === 'account' ? user('supervisor').id : opening.id, role: 'supervisor' as const, projectIds: ['south'] };
  let actor: SessionUser = opening, reads = 0, releaseOld!: () => void, releaseCurrent!: () => void;
  const oldWait = new Promise<void>(r => { releaseOld = r; }), currentWait = new Promise<void>(r => { releaseCurrent = r; });
  server.use(http.get('/api/me', () => HttpResponse.json(actor)), http.get(path, async () => {
    reads++;
    if (reads === 2) { await oldWait; return HttpResponse.json({ asOf, projects, items }); }
    if (reads >= 3) { await currentWait; return HttpResponse.json({ asOf, projects: projects.slice(1), items: [items[4]] }); }
    return HttpResponse.json({ asOf, projects, items });
  }));
  const view = mountQualityReview(opening);
  try {
    await screen.findByText('Fit latch');
    await userEvent.click(button('Refresh quality')); await waitFor(() => expect(reads).toBe(2));
    actor = current;
    await act(async () => { view.qc.setQueryData(ME_KEY, current); });
    await waitFor(() => expect(screen.queryByText('Fit latch')).toBeNull());
    releaseOld(); await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText('Fit latch')).toBeNull(); expect(screen.queryByText('Replace valve')).toBeNull();
    releaseCurrent(); await screen.findByText('Villa 09');
    expect(screen.queryByText('Fit latch')).toBeNull();
    expect(screen.queryByRole('option', { name: 'NE · East garden' })).toBeNull();
  } finally { releaseOld(); releaseCurrent(); view.unmount(); }
});

it('conceals cached work immediately when the same account becomes inactive without changing its role or sites', async () => {
  const actor = user('owner');
  server.use(http.get('/api/me', () => HttpResponse.json(actor)));
  const view = mountQualityReview(actor);
  try {
    await screen.findByText('Fit latch');
    await act(async () => { view.qc.setQueryData(ME_KEY, { ...actor, active: false }); });
    await waitFor(() => expect(screen.queryByText('Fit latch')).toBeNull());
    expect(screen.queryByText('Replace valve')).toBeNull(); expect(screen.queryByRole('button', { name: 'All 6' })).toBeNull();
  } finally { view.unmount(); }
});

it.each([403, 404])('keeps HTTP %s access refusal distinct from an empty or disconnected worklist', async status => {
  const actor = user('owner'); let meReads = 0;
  server.use(http.get('/api/me', () => { meReads++; return HttpResponse.json(actor); }));
  const view = mountQualityReview(actor);
  try {
    await screen.findByText('Fit latch'); const before = meReads;
    const message = status === 403 ? 'Quality access changed. Check your current account and assigned sites.' : 'Quality records are unavailable for this account.';
    server.use(http.get(path, () => HttpResponse.json({ code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', message }, { status })));
    await userEvent.click(button('Refresh quality'));
    await screen.findByText(message);
    expect(screen.queryByText('Fit latch')).toBeNull(); expect(screen.queryByText('No work in this view')).toBeNull();
    expect(screen.queryByRole('button', { name: 'All 0' })).toBeNull();
    expect(screen.queryByText('Reconnect to check site quality.')).toBeNull();
    if (status === 403) await waitFor(() => expect(meReads).toBeGreaterThan(before));
  } finally { view.unmount(); }
});

it('narrows counts by record type, keeps the project and ignores an unknown type in a bookmarked view', async () => {
  const u = userEvent.setup();
  renderApp('/?design=site-quality-handover&site=north&kind=retired');
  await screen.findByText('Replace valve');
  expect(button('All 5')).toBeTruthy();
  await u.selectOptions(screen.getByLabelText('Record type'), 'snag');
  await screen.findByRole('button', { name: 'All 3' });
  expect(button('Review 1')).toBeTruthy();
  expect(screen.queryByText('Old failure')).toBeNull();
  expect(screen.queryByText('Replace valve')).toBeNull();
  expect(screen.getByLabelText('Quality project')).toHaveProperty('value', 'north');
  await u.selectOptions(screen.getByLabelText('Record type'), 'handover');
  await screen.findByText('No work in this view');
  expect(button('All 0')).toBeTruthy();
  await u.selectOptions(screen.getByLabelText('Quality project'), 'south');
  expect(await screen.findByText('Villa 09')).toBeTruthy();
  expect(button('Review 1')).toBeTruthy();
});
