import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp } from '../test-utils';

/** Pass 9, 3.6: on a 390 px phone the supervisor reaches New from the top bar, and Site cash is a tab. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/stock/balances', () => HttpResponse.json([])),
    http.get('/api/work-orders', () => HttpResponse.json([])),
  );
});

describe('phone New menu', () => {
  it('supervisor issues material and records cash from New on the phone', async () => {
    renderApp('/stock/issue');
    await userEvent.click(await screen.findByRole('button', { name: 'New record' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: /Issue material/ }).getAttribute('href')).toBe('/stock/issue');
    expect(within(menu).getByRole('menuitem', { name: /Cash spend/ }).getAttribute('href')).toBe('/site-cash/new');
    expect(within(menu).getByRole('menuitem', { name: /Delivery without an order/ }).getAttribute('href')).toBe('/deliveries/without-order');
    // The phone's bottom tabs come last.
    const tabs = within(screen.getAllByRole('navigation', { name: 'Main' }).at(-1)!);
    expect(tabs.getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/', '/labour', '/dpr', '/site-cash']);
  });
});
