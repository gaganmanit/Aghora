import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, isQueued, sendOrQueue, setTokens } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { expectEachMessageOnceOnPage, renderApp, useFakeOutbox } from '../test-utils';
import { entriesOf, isOld, queueEntry, sendOutbox, type OutboxDraft, type OutboxStore } from './outbox';

// Pass 13, 1.1 (research R1): the phone's outbox. Fictional names and sites.
const server = setupServer();
const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
const other = { ...user('supervisor'), id: '00000000-0000-4000-8000-0000000000ff', name: 'Other Supervisor' };
let calls: string[];
let store: OutboxStore;

const draft = (over: Partial<OutboxDraft> = {}): OutboxDraft => ({
  userId: supervisor.id,
  kind: 'site_cash',
  label: 'Spend ₹450, P-1, 2026-12-26',
  summary: ['Spend: ₹450'],
  createPath: '/api/site-cash',
  body: { projectId: PROJECT.id, kind: 'spend', amountPaise: 45_000, requestId: crypto.randomUUID() },
  docType: 'site_cash',
  files: [{ blob: new Blob(['fictional bill'], { type: 'image/jpeg' }), name: 'bill.jpg', type: 'image/jpeg', requestId: crypto.randomUUID() }],
  submitPath: '/api/site-cash/:id/submit',
  openPath: '/site-cash/:id',
  ...over,
});

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
beforeEach(async () => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  store = await useFakeOutbox();
  calls = [];
  server.use(
    http.post('/api/site-cash', async ({ request }) => {
      calls.push(`site-cash ${((await request.json()) as { amountPaise: number }).amountPaise}`);
      return HttpResponse.json({ id: 'sc-1', status: 'draft' }, { status: 201 });
    }),
    http.post('/api/dpr', () => {
      calls.push('dpr');
      return HttpResponse.json({ id: 'dpr-1', status: 'draft' }, { status: 201 });
    }),
    // jsdom's photo bodies cannot be read back in a handler, so only the order is checked.
    http.post('/api/files', () => {
      calls.push('file');
      return HttpResponse.json({ id: crypto.randomUUID() }, { status: 201 });
    }),
    http.post('/api/site-cash/:id/submit', ({ params }) => {
      calls.push(`submit ${String(params.id)}`);
      return HttpResponse.json({ id: params.id, status: 'submitted' });
    }),
  );
});

describe('the outbox', () => {
  it('a network failure queues the entry with its photos', async () => {
    const out = await sendOrQueue(draft(), () => Promise.reject(new TypeError('Failed to fetch')));
    expect(isQueued(out)).toBe(true);
    const [kept] = await entriesOf(supervisor.id);
    expect(kept).toMatchObject({ kind: 'site_cash', recordId: null, uploaded: 0, error: null });
    expect(kept!.files).toHaveLength(1);
    expect(await kept!.files[0]!.blob.text()).toBe('fictional bill');
    // "Not saved: no connection" from the phone itself is the same: queued.
    const offline = await sendOrQueue(draft(), () => Promise.reject(new ApiError(0, 'NOT_SAVED_NO_CONNECTION', ERROR_MESSAGES.NOT_SAVED_NO_CONNECTION)));
    expect(isQueued(offline)).toBe(true);
    expect(await entriesOf(supervisor.id)).toHaveLength(2);
  });

  it('a 422 does not queue', async () => {
    const refused = new ApiError(422, 'SITE_CASH_HEAD', ERROR_MESSAGES.SITE_CASH_HEAD);
    await expect(sendOrQueue(draft(), () => Promise.reject(refused))).rejects.toBe(refused);
    await expect(sendOrQueue(draft(), () => Promise.reject(new ApiError(500, 'INTERNAL', 'Internal server error')))).rejects.toThrow('Internal server error');
    expect(await entriesOf(supervisor.id)).toHaveLength(0);
  });

  it('entries send oldest first when online', async () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(2_000);
    await queueEntry(draft({ body: { projectId: PROJECT.id, kind: 'spend', amountPaise: 11_100, requestId: crypto.randomUUID() } }));
    await queueEntry(draft({ kind: 'dpr', createPath: '/api/dpr', docType: 'dpr', submitPath: null, label: 'Daily report, P-1, 26 Dec 2026' }));
    vi.restoreAllMocks();
    const r = await sendOutbox(supervisor.id);
    expect(r).toEqual({ sent: 2, refused: 0, offline: false });
    expect(calls).toEqual(['site-cash 11100', 'file', 'submit sc-1', 'dpr', 'file']);
    expect(await entriesOf(supervisor.id)).toHaveLength(0);
  });

  it('a refusal stops that entry with its message, and the next one still goes', async () => {
    await queueEntry(draft({ createPath: '/api/site-cash/refused' }));
    await queueEntry(draft({ kind: 'dpr', createPath: '/api/dpr', docType: 'dpr', submitPath: null }));
    server.use(http.post('/api/site-cash/refused', () => HttpResponse.json({ code: 'PROJECT_CLOSED', message: 'P-1 is closed' }, { status: 422 })));
    const r = await sendOutbox(supervisor.id);
    expect(r).toMatchObject({ sent: 1, refused: 1 });
    const [left] = await entriesOf(supervisor.id);
    expect(left!.error).toEqual({ code: 'PROJECT_CLOSED', message: 'P-1 is closed' });
    // The next automatic try leaves it alone; Send now tries it again.
    calls = [];
    await sendOutbox(supervisor.id);
    expect(calls).toEqual([]);
  });

  it("another user's entries are not sent", async () => {
    await queueEntry(draft({ userId: other.id }));
    const r = await sendOutbox(supervisor.id);
    expect(r.sent).toBe(0);
    expect(calls).toEqual([]);
    expect(await entriesOf(other.id)).toHaveLength(1);
    expect(await entriesOf(supervisor.id)).toHaveLength(0);
  });

  it('attendance cannot be queued', async () => {
    await expect(queueEntry(draft({ kind: 'attendance' as never }))).rejects.toThrow('cannot wait in the outbox');
    expect(await entriesOf(supervisor.id)).toHaveLength(0);
  });

  it('an entry older than 7 days is old, and is kept', async () => {
    const e = await queueEntry(draft());
    expect(isOld(e, e.createdAt + 6 * 86_400_000)).toBe(false);
    expect(isOld(e, e.createdAt + 8 * 86_400_000)).toBe(true);
  });
});

describe('the outbox on screen', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/projects', () => HttpResponse.json([PROJECT])),
      http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
      http.get('/api/stock/balances', () => HttpResponse.json([])),
      http.get('/api/work-orders', () => HttpResponse.json([])),
      http.post('/api/auth/logout', () => new HttpResponse(null, { status: 204 })),
      // Still no signal: nothing goes.
      http.post('/api/site-cash', () => HttpResponse.error()),
    );
  });

  it('sign-out with entries waiting asks first', async () => {
    await queueEntry(draft());
    await queueEntry(draft());
    renderApp('/stock/issue');
    expect(await screen.findByRole('button', { name: '2 entries waiting to send' })).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: 'Account menu' }).at(-1)!);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    const ask = await screen.findByRole('dialog', { name: 'Entries not sent' });
    expect(within(ask).getByText('2 entries have not been sent. Sign out and delete them?')).toBeTruthy();
    // Staying keeps them.
    await userEvent.click(within(ask).getByRole('button', { name: 'Stay signed in' }));
    expect(await entriesOf(supervisor.id)).toHaveLength(2);
    expect(localStorage.getItem('aghora.session')).not.toBeNull();
    await userEvent.click(screen.getAllByRole('button', { name: 'Account menu' }).at(-1)!);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Entries not sent' })).getByRole('button', { name: 'Sign out and delete' }));
    await vi.waitFor(async () => expect(await entriesOf(supervisor.id)).toHaveLength(0));
    await vi.waitFor(() => expect(localStorage.getItem('aghora.session')).toBeNull());
  });

  it('a refused entry shows its message once, with Open and Discard', async () => {
    const e = await queueEntry(draft({ label: 'Spend ₹450, P-1, 26 Dec 2026' }));
    await store.put({ ...e, error: { code: 'PROJECT_CLOSED', message: 'P-1 is closed, so nothing can be recorded on it.' } });
    renderApp('/stock/issue');
    await userEvent.click(await screen.findByRole('button', { name: '1 entry waiting to send' }));
    expect(screen.getAllByText('P-1 is closed, so nothing can be recorded on it.')).toHaveLength(1);
    expectEachMessageOnceOnPage();
    // Nothing was saved, so Open shows what was typed.
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const typed = await screen.findByRole('dialog', { name: 'Spend ₹450, P-1, 26 Dec 2026' });
    expect(within(typed).getByText('Spend: ₹450')).toBeTruthy();
    expect(within(typed).getByText('1 photo kept on this phone')).toBeTruthy();
    await userEvent.click(within(typed).getByRole('button', { name: 'Close' }));
    // Discard asks first.
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Discard this entry?' })).getByRole('button', { name: 'Discard' }));
    await vi.waitFor(async () => expect(await entriesOf(supervisor.id)).toHaveLength(0));
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: 'Waiting to send' })).toBeNull());
  });
});
