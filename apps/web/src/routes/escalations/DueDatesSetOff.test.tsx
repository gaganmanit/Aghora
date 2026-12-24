import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { setOffMonth } from './DueDates';

// Pass 10, 4.12: a filed GSTR-3B links to Group 1's Set off and pay (1.5) on the GST page.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/escalations/rules', () => HttpResponse.json([])),
    http.get('/api/escalations/sources', () => HttpResponse.json([])),
    http.get('/api/escalations/tickets', () => HttpResponse.json([])),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: 'Nothing pending' })),
    http.get('/api/dms/not-seen', () => HttpResponse.json([])),
    http.get('/api/compliance/own-dates', () => HttpResponse.json([])),
    http.get('/api/compliance/due', () =>
      HttpResponse.json([
        { kind: 'gstr3b', period: '2026-11', dueOn: '2026-12-20', filed: { filedOn: '2026-12-19', reference: 'AA2311260012345', filedByName: 'accountant user' } },
        { kind: 'gstr3b', period: '2026-10', dueOn: '2026-11-20', filed: null },
      ]),
    ),
  );
});

it('the filed GSTR-3B row links to Set off and pay', async () => {
  const { container } = renderApp('/escalations');
  const filed = within(await screen.findByRole('listitem', { name: 'GSTR-3B for Nov 2026' }));
  expect(filed.getByRole('link', { name: 'Set off and pay for GSTR-3B for Nov 2026' }).getAttribute('href')).toBe('/gst?period=2026-11');
  expect(within(screen.getByRole('listitem', { name: 'GSTR-3B for Oct 2026' })).queryByRole('link')).toBeNull();
  expectEachMessageOnce(container);
});

it('a quarter goes to its last month', () => {
  expect(setOffMonth('2026-Q3')).toBe('2026-12');
  expect(setOffMonth('2026-Q4')).toBe('2027-03');
  expect(setOffMonth('2026-11')).toBe('2026-11');
});

it('review M-7: a filed quarter with no certificate list says the list is not made', async () => {
  server.use(
    http.get('/api/compliance/due', () =>
      HttpResponse.json([{ kind: 'tds_certificate', period: '2026-Q2', dueOn: '2026-11-15', filed: null, certificates: { total: 0, open: 0, statementFiled: true, listNotMade: true } }]),
    ),
  );
  renderApp('/escalations');
  expect(await screen.findByRole('link', { name: 'List not made yet' })).toBeTruthy();
});
