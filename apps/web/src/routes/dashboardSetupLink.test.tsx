import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { renderApp } from '../test-utils';
import type { DesignState } from '../dashboards/types';

/** Pass 11, 4.13 (research AN1): the classic dashboard says where to start while set-up runs. */
const server = setupServer();
let design: DesignState;
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const summary = {
  asOf: '2026-12-25', fy: '26-27', fyFrom: '2026-04-01', cashBankPaise: 0, receivablesPaise: 0, payablesPaise: 0, recent: [],
  openCounts: { draft: 0, submitted: 0, verified: 0 }, open: [], projects: [],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/dashboard/design', () => HttpResponse.json(design)),
    http.get('/api/dashboard/summary', () => HttpResponse.json(summary)),
    http.get('/api/dashboard/getting-started', () =>
      HttpResponse.json({ view: 'office', today: '2026-12-25', done: 3, total: 17, allDone: false, canMarkNotNeeded: true, limits: [], next: null, groups: [] }),
    ),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: 'Nothing pending' })),
  );
});

describe('the classic dashboard during set-up', () => {
  it('a fresh database shows the link and no all caught up; after a first voucher the link goes', async () => {
    // A user who chose Classic keeps it, and sees where to start.
    design = { userDesign: 'classic', companyDefault: 'classic', effective: 'classic', setupRunning: true };
    const first = renderApp('/');
    const link = await screen.findByRole('link', { name: 'Getting started: 3 of 17 done' });
    expect(link.getAttribute('href')).toBe('/?design=getting-started');
    expect(await screen.findByText('Nothing waiting yet.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See Getting started.' })).toBeTruthy();
    expect(screen.queryByText("You're all caught up")).toBeNull();
    first.unmount();

    design = { userDesign: 'classic', companyDefault: 'classic', effective: 'classic', setupRunning: false };
    renderApp('/');
    expect(await screen.findByText("You're all caught up")).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Getting started/ })).toBeNull();
    expect(screen.queryByText('Nothing waiting yet.')).toBeNull();
  });
});
