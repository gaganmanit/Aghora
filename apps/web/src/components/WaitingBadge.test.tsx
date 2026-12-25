import { renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../api';
import { testQueryClient } from '../test-utils';
import { showWaitingCount, useWaitingCount } from './WaitingBadge';

/** Pass 11, 4.7 (research D2): the waiting count in the tab title and on the app icon. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  Reflect.deleteProperty(navigator, 'setAppBadge');
  Reflect.deleteProperty(navigator, 'clearAppBadge');
});
afterAll(() => server.close());
beforeEach(() => setTokens({ accessToken: 't', refreshToken: 'r' }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={testQueryClient()}>{children}</QueryClientProvider>;

describe('WaitingBadge', () => {
  it('the title shows the count', async () => {
    server.use(http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 2, tickets: 1, total: 3 })));
    renderHook(() => useWaitingCount(), { wrapper });
    await waitFor(() => expect(document.title).toBe('(3) Aghora ERP'));
    showWaitingCount(0);
    expect(document.title).toBe('Aghora ERP');
  });

  it('the badge is set when supported and cleared at zero', () => {
    const setAppBadge = vi.fn(async () => {});
    const clearAppBadge = vi.fn(async () => {});
    Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: setAppBadge });
    Object.defineProperty(navigator, 'clearAppBadge', { configurable: true, value: clearAppBadge });
    showWaitingCount(4);
    expect(setAppBadge).toHaveBeenCalledWith(4);
    showWaitingCount(0);
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
    // A refused badge is ignored.
    Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: () => Promise.reject(new Error('not allowed')) });
    expect(() => showWaitingCount(2)).not.toThrow();
  });

  it('no Badging API: no error', () => {
    expect('setAppBadge' in navigator).toBe(false);
    expect(() => showWaitingCount(5)).not.toThrow();
    expect(document.title).toBe('(5) Aghora ERP');
  });
});
