import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

// Pass 10, 3.5 (research R2): the supervisor counts the cash at their site, on a phone.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
const today = todayIst();
let posts: Array<Record<string, unknown>>;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posts = [];
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/projects/${PROJECT.id}/site-cash`, () => HttpResponse.json({ project: { id: PROJECT.id, code: PROJECT.code, name: PROJECT.name }, cashHeldPaise: 845_000, heads: [], entries: [] })),
    http.get('/api/site-cash/counts', () => HttpResponse.json({ rows: [], spendsWaitingPaise: 15_000 })),
    http.post('/api/site-cash/counts', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posts.push(body);
      const counted = body.countedPaise as number;
      if (counted !== 845_000 && !body.reason) return HttpResponse.json({ code: 'CASH_COUNT_REASON', message: ERROR_MESSAGES.CASH_COUNT_REASON }, { status: 422 });
      return HttpResponse.json({
        id: '00000000-0000-4000-8000-000000000999', projectId: PROJECT.id, projectCode: PROJECT.code, countedOn: today, bookPaise: 845_000, countedPaise: counted,
        differencePaise: counted - 845_000, reason: body.reason ?? null, countedBy: supervisor.id, countedByName: 'supervisor user', createdAt: `${today}T05:00:00Z`,
        spendsWaitingPaise: 15_000, spendsWaitingText: 'Spends waiting for approval: ₹150',
      }, { status: 201 });
    }),
  );
});

it('supervisor counts at 390 px', async () => {
  renderApp('/site-cash');
  await userEvent.click(await screen.findByRole('button', { name: 'Count cash' }));
  const dialog = await screen.findByRole('dialog', { name: 'Count the cash' });
  expect(within(dialog).getByText('Books say ₹8,450')).toBeTruthy();
  expect(within(dialog).getByText('Spends waiting for approval: ₹150')).toBeTruthy();
  await userEvent.type(within(dialog).getByLabelText(/^Cash in the box/), '8450');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save count' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ projectId: PROJECT.id, countedOn: today, countedPaise: 845_000 });
  expect(posts[0]!.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(await screen.findByText(/Count saved/)).toBeTruthy();
});

it('difference asks for a reason once', async () => {
  const { container } = renderApp('/site-cash');
  await userEvent.click(await screen.findByRole('button', { name: 'Count cash' }));
  const dialog = await screen.findByRole('dialog', { name: 'Count the cash' });
  await userEvent.type(within(dialog).getByLabelText(/^Cash in the box/), '8200');
  expect(within(dialog).getByText('Short by ₹250')).toBeTruthy();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save count' }));
  // Asked beside the reason box, once; nothing sent without it.
  expect(await within(dialog).findAllByText(ERROR_MESSAGES.CASH_COUNT_REASON)).toHaveLength(1);
  expect(posts).toHaveLength(0);
  expectEachMessageOnce(document.body);
  await userEvent.type(within(dialog).getByLabelText('Why does it differ?'), 'Tea bill not yet entered (fictional)');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save count' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ countedPaise: 820_000, reason: 'Tea bill not yet entered (fictional)' });
  expectEachMessageOnce(container);
});
