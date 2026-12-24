import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const TEXT = 'Daily reports missing: 1 (SITE-A)\nClient demands overdue: 2 (₹3,40,000)';

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/escalations/rules', () => HttpResponse.json([])),
    http.get('/api/escalations/sources', () => HttpResponse.json([])),
    http.get('/api/escalations/tickets', () => HttpResponse.json([])),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: TEXT })),
    http.get('/api/compliance/due', () => HttpResponse.json([])),
    http.get('/api/compliance/own-dates', () => HttpResponse.json([])),
    http.get('/api/dms/not-seen', () => HttpResponse.json([])),
  );
});

describe("Today's summary on WhatsApp", () => {
  it('WhatsApp button opens wa.me with the summary', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderApp('/escalations');
    const button = await screen.findByRole('button', { name: "Send today's summary on WhatsApp" });
    await waitFor(() => expect(button.matches(':disabled')).toBe(false));
    await userEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);
    const [url, target] = open.mock.calls[0]!;
    expect(String(url).startsWith('https://wa.me/?text=Daily%20reports%20missing')).toBe(true);
    expect(String(url)).toBe('https://wa.me/?text=' + encodeURIComponent(TEXT));
    expect(target).toBe('_blank');
  });
});
