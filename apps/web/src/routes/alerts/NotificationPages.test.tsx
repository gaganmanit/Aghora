import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, user } from '../../test-fixtures';
import { NotificationBell, NotificationsPage, type Notification } from './notifications';

vi.mock('@tanstack/react-router', async original => ({ ...await original<typeof import('@tanstack/react-router')>(), useNavigate: () => vi.fn(), useRouterState: () => '/notifications', Link: ({ to, children, ...props }: { to: string; children: import('react').ReactNode }) => <a href={to} {...props}>{children}</a> }));
const server = setupServer(), initialActor = user('owner');
const stamp = '2026-12-13T01:00:00.000Z';
const rows = Array.from({ length: 91 }, (_, index): Notification => ({
  id: newId(), kind: 'gst', severity: 'info', title: `Fictional notification ${String(index + 1).padStart(3, '0')}`,
  body: null, link: null, entityType: null, entityId: null, readAt: null,
  // Every boundary ties deliberately. An opaque cursor, rather than createdAt alone, is required.
  createdAt: stamp,
}));
let actor = initialActor, requests: URL[], readAllCalls: number, readAllFailed: boolean;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  actor = initialActor; requests = []; readAllCalls = 0; readAllFailed = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 91 })),
    http.post('/api/notifications/read-all', async ({ request }) => {
      readAllCalls++;
      expect(await request.json()).toEqual({ expectedOperatorId: actor.id });
      return readAllFailed ? HttpResponse.json({ code: 'OFFLINE', message: 'Could not mark notifications read' }, { status: 503 }) : HttpResponse.json({ ok: true });
    }),
  );
});
function mount(bell: boolean | 'both' = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  client.setQueryData(['me'], actor);
  render(<QueryClientProvider client={client}>{bell === 'both' ? <><NotificationBell /><NotificationsPage /></> : bell ? <NotificationBell /> : <NotificationsPage />}</QueryClientProvider>);
  return client;
}
function list() { return within(screen.getByRole('region', { name: 'Notification list' })); }
function respond(items: Notification[], hasMore: boolean, nextCursor?: string | null) {
  return HttpResponse.json({ items, hasMore, unreadCount: 91, ...(nextCursor !== undefined ? { nextCursor } : {}) });
}
function cursorPages(failThird: () => boolean = () => false) {
  server.use(http.get('/api/notifications', ({ request }) => {
    const url = new URL(request.url); requests.push(url);
    const cursor = url.searchParams.get('cursor');
    if (!cursor && !url.searchParams.has('before')) return respond(rows.slice(0, 30), true, 'opaque_page_2-A');
    if (cursor === 'opaque_page_2-A') return respond(rows.slice(30, 60), true, 'opaque_page_3-B');
    if (cursor === 'opaque_page_3-B') return failThird()
      ? HttpResponse.json({ code: 'OFFLINE', message: 'Older notifications interrupted' }, { status: 503 })
      : respond(rows.slice(60, 61), false, null);
    // Timestamp-only paging cannot safely traverse the deliberately tied rows.
    return respond([], false, null);
  }));
}

it('uses each opaque cursor once, keeps timestamp ties and follows the final page boundary', async () => {
  cursorPages(); mount(); await screen.findByText(rows[0]!.title);
  await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
  await screen.findByText(rows[59]!.title);
  await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
  await screen.findByText(rows[60]!.title);
  expect(list().getAllByRole('listitem')).toHaveLength(61);
  expect(requests.map(url => url.searchParams.get('cursor'))).toEqual([null, 'opaque_page_2-A', 'opaque_page_3-B']);
  expect(requests.every(url => !url.searchParams.has('before'))).toBe(true);
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
});

it('uses the legacy before fallback without refetching prior older pages and de-duplicates overlapping IDs', async () => {
  const boundary1 = '2026-12-12T02:00:00.000Z', boundary2 = '2026-12-11T02:00:00.000Z';
  const first = rows.slice(0, 30).map(n => ({ ...n, createdAt: boundary1 }));
  const second = [first[29]!, ...rows.slice(30, 59).map(n => ({ ...n, createdAt: boundary2 }))];
  server.use(http.get('/api/notifications', ({ request }) => {
    const url = new URL(request.url); requests.push(url);
    const before = url.searchParams.get('before');
    if (!before) return respond(first, true);
    if (before === boundary1) return respond(second, true);
    if (before === boundary2) return respond(rows.slice(59, 60), false);
    return respond([], false);
  }));
  mount(); await screen.findByText(rows[0]!.title);
  await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
  await screen.findByText(rows[58]!.title);
  expect(list().getAllByRole('listitem')).toHaveLength(59);
  await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
  await screen.findByText(rows[59]!.title);
  expect(requests.map(url => url.searchParams.get('before'))).toEqual([null, boundary1, boundary2]);
  expect(list().getAllByRole('listitem')).toHaveLength(60);
});

it('retains loaded rows through a load-more failure and retries the failed boundary explicitly', async () => {
  let fail = true; cursorPages(() => fail); mount(); await screen.findByText(rows[0]!.title);
  await userEvent.click(screen.getByRole('button', { name: 'Show older' })); await screen.findByText(rows[59]!.title);
  await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
  await screen.findByText('Older notifications interrupted');
  expect(list().getAllByRole('listitem')).toHaveLength(60);
  expect(screen.getByText(rows[59]!.title)).toBeTruthy();
  fail = false;
  await userEvent.click(screen.getByRole('button', { name: 'Retry older notifications' }));
  await screen.findByText(rows[60]!.title);
  expect(requests.filter(url => url.searchParams.get('cursor') === 'opaque_page_2-A')).toHaveLength(1);
  expect(requests.filter(url => url.searchParams.get('cursor') === 'opaque_page_3-B')).toHaveLength(2);
});

it('does not claim everything is read when an unread retrieval fails', async () => {
  server.use(http.get('/api/notifications', ({ request }) => new URL(request.url).searchParams.get('filter') === 'unread'
    ? HttpResponse.json({ code: 'OFFLINE', message: 'Unread retrieval interrupted' }, { status: 503 })
    : respond(rows.slice(0, 1), false, null)));
  mount(); await screen.findByText(rows[0]!.title);
  await userEvent.click(screen.getByRole('tab', { name: /^Unread/ }));
  await screen.findByText('Unread retrieval interrupted');
  expect(screen.queryByText('You have read everything')).toBeNull();
  expect(screen.queryByText(rows[0]!.title)).toBeNull();
});

it('shows failed read-all feedback and preserves unread notification status', async () => {
  readAllFailed = true;
  server.use(http.get('/api/notifications', () => respond(rows.slice(0, 1), false, null)));
  mount(); await screen.findByText(rows[0]!.title);
  await userEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
  await waitFor(() => expect(readAllCalls).toBe(1));
  await screen.findByText('Could not mark notifications read');
  expect(list().getByLabelText('Unread')).toBeTruthy();
  expect(screen.queryByText('You have read everything')).toBeNull();
});

it('starts an unread filter at its own first page without retaining previous all-page rows', async () => {
  cursorPages(); mount(); await screen.findByText(rows[0]!.title);
  await userEvent.click(screen.getByRole('button', { name: 'Show older' })); await screen.findByText(rows[59]!.title);
  server.use(http.get('/api/notifications', ({ request }) => {
    const url = new URL(request.url); requests.push(url);
    expect(url.searchParams.get('filter')).toBe('unread'); expect(url.searchParams.has('cursor')).toBe(false);
    return respond([rows[90]!], false, null);
  }));
  await userEvent.click(screen.getByRole('tab', { name: /^Unread/ })); await screen.findByText(rows[90]!.title);
  expect(list().getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByText(rows[0]!.title)).toBeNull(); expect(screen.queryByText(rows[59]!.title)).toBeNull();
});

it('does not show the previous operator’s list when the signed-in actor changes', async () => {
  server.use(http.get('/api/notifications', () => respond([actor.id === initialActor.id ? rows[0]! : rows[90]!], false, null)));
  const client = mount(); await screen.findByText(rows[0]!.title);
  actor = user('owner');
  await act(async () => { client.setQueryData(['me'], actor); });
  await waitFor(() => expect(screen.queryByText(rows[0]!.title)).toBeNull());
  await screen.findByText(rows[90]!.title);
  expect(list().getAllByRole('listitem')).toHaveLength(1);
});


it('shows a failed bell retrieval with explicit retry instead of claiming there are no notifications', async () => {
  let fail = true;
  server.use(http.get('/api/notifications', () => fail ? HttpResponse.json({ code: 'OFFLINE', message: 'Bell retrieval interrupted' }, { status: 503 }) : respond(rows.slice(0, 1), false, null)));
  mount(true); await userEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
  await screen.findByText('Bell retrieval interrupted');
  expect(screen.queryByText('No notifications')).toBeNull();
  fail = false; await userEvent.click(screen.getByRole('button', { name: 'Retry notifications' }));
  await screen.findByText(rows[0]!.title);
});

it('shows read-all failure inside the bell panel while keeping unread rows', async () => {
  readAllFailed = true; server.use(http.get('/api/notifications', () => respond(rows.slice(0, 1), false, null)));
  mount(true); await userEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
  const panel = within(await screen.findByRole('dialog', { name: 'Notifications' }));
  await panel.findByText(rows[0]!.title);
  await userEvent.click(panel.getByRole('button', { name: 'Mark all read' }));
  await panel.findByText('Could not mark notifications read');
  expect(panel.getByLabelText('Unread')).toBeTruthy();
});

it('keeps cached notifications private after definitive read loss, including a later transient failure, until successful recovery', async () => {
  let status = 200;
  server.use(http.get('/api/notifications', () => status === 200 ? respond(rows.slice(0, 1), false, null) : HttpResponse.json({ code: 'UNAVAILABLE', message: 'Notification access unavailable' }, { status })));
  const client = mount(); await screen.findByText(rows[0]!.title);
  status = 403; await act(async () => { await client.refetchQueries({ queryKey: ['notifications', 'list'] }); });
  await waitFor(() => expect(screen.queryByText(rows[0]!.title)).toBeNull());
  status = 503; await act(async () => { await client.refetchQueries({ queryKey: ['notifications', 'list'] }); });
  expect(screen.queryByText(rows[0]!.title)).toBeNull(); expect(screen.queryByText('No notifications yet')).toBeNull();
  status = 200; await userEvent.click(screen.getByRole('button', { name: 'Retry notifications' }));
  await screen.findByText(rows[0]!.title);
});

it('does not send a stale operator’s read-all request and hides the previous operator’s rows', async () => {
  server.use(http.get('/api/notifications', () => respond([actor.id === initialActor.id ? rows[0]! : rows[90]!], false, null)));
  const client = mount(); await screen.findByText(rows[0]!.title); actor = user('owner');
  await userEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
  await screen.findByText(/account changed/i); expect(readAllCalls).toBe(0);
  await screen.findByText(rows[90]!.title); expect(screen.queryByText(rows[0]!.title)).toBeNull();
  expect(client.getQueryData<{ id: string }>(['me'])?.id).toBe(actor.id);
});


it('surfaces an atomic read-all operator mismatch without changing unread status', async () => {
  server.use(http.get('/api/notifications', () => respond(rows.slice(0, 1), false, null)),
    http.post('/api/notifications/read-all', async ({ request }) => {
      readAllCalls++; expect(await request.json()).toEqual({ expectedOperatorId: initialActor.id });
      return HttpResponse.json({ code: 'NOTIFICATION_OPERATOR_CHANGED', message: 'The operator changed before marking notifications read' }, { status: 409 });
    }));
  mount(); await screen.findByText(rows[0]!.title);
  await userEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
  await screen.findByText('The operator changed before marking notifications read');
  expect(readAllCalls).toBe(1); expect(list().getByLabelText('Unread')).toBeTruthy();
});

it('replaces an open bell panel when the signed-in actor changes', async () => {
  server.use(http.get('/api/notifications', () => respond([actor.id === initialActor.id ? rows[0]! : rows[90]!], false, null)));
  const client = mount(true); await userEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
  await screen.findByText(rows[0]!.title); actor = user('owner');
  await act(async () => { client.setQueryData(['me'], actor); });
  await waitFor(() => expect(screen.queryByText(rows[0]!.title)).toBeNull());
  await screen.findByText(rows[90]!.title);
});


it('keeps previously cached all rows concealed after unread access loss when returning to an all filter that fails transiently', async () => {
  let denyUnread = false, failAll = false;
  server.use(http.get('/api/notifications', ({ request }) => {
    const unread = new URL(request.url).searchParams.get('filter') === 'unread';
    return denyUnread && unread ? HttpResponse.json({ code: 'FORBIDDEN', message: 'Unread access lost' }, { status: 403 })
      : failAll && !unread ? HttpResponse.json({ code: 'OFFLINE', message: 'All retrieval interrupted' }, { status: 503 })
      : respond(rows.slice(0, 1), false, null);
  }));
  mount(); await screen.findByText(rows[0]!.title);
  denyUnread = true; await userEvent.click(screen.getByRole('tab', { name: /^Unread/ })); await screen.findByText('Unread access lost');
  failAll = true; await userEvent.click(screen.getByRole('tab', { name: 'All' })); await screen.findByText('All retrieval interrupted');
  expect(screen.queryByText(rows[0]!.title)).toBeNull();
});


it('conceals an already open cached bell panel when the page definitively loses notification access', async () => {
  let failPage = false;
  server.use(http.get('/api/notifications', ({ request }) => failPage && new URL(request.url).searchParams.get('limit') === '30'
    ? HttpResponse.json({ code: 'FORBIDDEN', message: 'Notification page access lost' }, { status: 403 })
    : respond(rows.slice(0, 1), false, null)));
  const client = mount('both'); await screen.findByText(rows[0]!.title);
  await userEvent.click(screen.getByRole('button', { name: /^Notifications,/ }));
  const panel = within(await screen.findByRole('dialog', { name: 'Notifications' }));
  await panel.findByText(rows[0]!.title); failPage = true;
  await act(async () => { await client.refetchQueries({ queryKey: ['notifications', 'list', 'pages'] }); });
  await waitFor(() => expect(panel.queryByText(rows[0]!.title)).toBeNull());
});

it('conceals both inboxes after identity preflight denial until identity and rows have recovered', async () => {
  let identity = 200, feed = 200;
  server.use(
    http.get('/api/me', () => identity === 200 ? HttpResponse.json(actor)
      : HttpResponse.json({ code: 'CANNOT_CONFIRM', message: 'Cannot confirm this account' }, { status: identity })),
    http.get('/api/notifications', () => feed === 200 ? respond([rows[0]!], false, null)
      : HttpResponse.json({ code: 'TEMPORARY', message: 'Inbox unavailable' }, { status: feed })),
  );
  mount('both');
  await list().findByText(rows[0]!.title);
  await userEvent.click(await screen.findByRole('button', { name: 'Notifications, 91 unread' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Notifications' }));
  await panel.findByText(rows[0]!.title);
  identity = 403; feed = 503;
  await userEvent.click(panel.getByRole('button', { name: 'Mark all read' }));
  await waitFor(() => expect(screen.queryAllByText(rows[0]!.title)).toHaveLength(0));
  expect(readAllCalls).toBe(0);
  expect(screen.queryByRole('button', { name: 'Notifications, 91 unread' })).toBeNull();
  identity = 503;
  await userEvent.click(panel.getByRole('button', { name: 'Retry account check' }));
  expect(screen.queryAllByText(rows[0]!.title)).toHaveLength(0);
  identity = 200;
  await userEvent.click(panel.getByRole('button', { name: 'Retry account check' }));
  await panel.findByText('Inbox unavailable');
  expect(screen.queryAllByText(rows[0]!.title)).toHaveLength(0);
  feed = 200;
  await userEvent.click(panel.getByRole('button', { name: 'Retry notifications' }));
  await panel.findByText(rows[0]!.title);
  expect(list().queryByText(rows[0]!.title)).toBeNull();
  expect(readAllCalls).toBe(0);
});

it.each(['role', 'site'])('withdraws cached rows and blocks the old read-all after a %s change with the same user ID', async change => {
  actor = { ...actor, role: 'supervisor', projectIds: [newId()] };
  const site = actor.projectIds[0];
  server.use(http.get('/api/notifications', () => respond([
    actor.role === 'supervisor' && actor.projectIds[0] === site ? rows[0]! : rows[90]!,
  ], false, null)));
  mount();
  await list().findByText(rows[0]!.title);
  actor = change === 'role' ? { ...actor, role: 'accountant' } : { ...actor, projectIds: [newId()] };
  await userEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
  await list().findByText(rows[90]!.title);
  expect(list().queryByText(rows[0]!.title)).toBeNull();
  expect(readAllCalls).toBe(0);
});
