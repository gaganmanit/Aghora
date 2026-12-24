import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnceOnPage, renderApp } from '../../test-utils';

// Pass 10, 3.6 (research R1, U7): Close asks first. The first tap shows what is still open.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const items = [{ key: 'stock', label: 'Stock on hand', count: 1, amountPaise: 456_000, link: '/stock' }];
let closes: Array<Record<string, unknown>>;
let patches: number;
const setup = (role: 'owner' | 'manager') => {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/projects/${PROJECT.id}/close-check`, () => HttpResponse.json({ items })),
    http.patch(`/api/projects/${PROJECT.id}`, () => ((patches += 1), HttpResponse.json(PROJECT))),
    http.post(`/api/projects/${PROJECT.id}/close`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      closes.push(body);
      if (role !== 'owner' || !body.reason) return HttpResponse.json({ code: 'PROJECT_HAS_OPEN_ITEMS', message: ERROR_MESSAGES.PROJECT_HAS_OPEN_ITEMS(1), items }, { status: 409 });
      return HttpResponse.json({ ...PROJECT, status: 'closed' });
    }),
  );
};
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  closes = [];
  patches = 0;
});

it('Close asks first', async () => {
  setup('manager');
  renderApp('/masters');
  const row = (await screen.findByText(PROJECT.name)).closest('tr')!;
  await userEvent.click(within(row).getByRole('button', { name: 'Close' }));
  const dialog = await screen.findByRole('dialog');
  expect(closes).toHaveLength(0);
  expect(patches).toBe(0);
  expect(await within(dialog).findByText('Stock on hand')).toBeTruthy();
  expect(within(dialog).getByRole('link', { name: /Stock on hand/ }).getAttribute('href')).toBe('/stock');
  // The manager cannot close with items open: no Close button, no reason box.
  expect(within(dialog).queryByRole('button', { name: 'Close project' })).toBeNull();
  expect(within(dialog).queryByLabelText(/Reason/)).toBeNull();
  expectEachMessageOnceOnPage();
});

it('owner closes with a reason, on a phone', async () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  setup('owner');
  renderApp('/masters');
  await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('Stock on hand')).toBeTruthy();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close project' }));
  expect(await within(dialog).findByText(ERROR_MESSAGES.PROJECT_CLOSE_REASON)).toBeTruthy();
  expect(closes).toHaveLength(0);
  await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Bags written off by the CA (fictional)');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close project' }));
  await waitFor(() => expect(closes).toEqual([{ reason: 'Bags written off by the CA (fictional)' }]));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches).toBe(0);
});
