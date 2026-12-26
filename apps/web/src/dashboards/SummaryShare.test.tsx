import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp } from '../test-utils';

// Pass 10, 4.9 (research U4): today's summary goes out on WhatsApp from the dashboard header too.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const OFFICE_TEXT = 'Daily reports missing: 1 (SITE-A)\nClient demands overdue: 2 (₹3,40,000)';
const SITE_TEXT = 'Daily reports missing: 1 (SITE-A)\nHires past return date: 1';
let me: SessionUser;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: me.role === 'supervisor' ? SITE_TEXT : OFFICE_TEXT })),
  );
});

async function share() {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  renderApp('/');
  const button = await screen.findByRole('button', { name: "Send today's summary on WhatsApp" });
  await waitFor(() => expect(button.matches(':disabled')).toBe(false));
  await userEvent.click(button);
  expect(open).toHaveBeenCalledTimes(1);
  return decodeURIComponent(String(open.mock.calls[0]![0]).replace('https://wa.me/?text=', ''));
}

it('summary button on the dashboard opens WhatsApp', async () => {
  me = user('owner');
  expect(await share()).toBe(OFFICE_TEXT);
});

it("a supervisor's text has no rupee amount", async () => {
  me = { ...user('supervisor'), projectIds: [PROJECT.id] };
  const text = await share();
  expect(text).toBe(SITE_TEXT);
  expect(text).not.toContain('₹');
});
