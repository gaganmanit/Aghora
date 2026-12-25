import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

// Pass 11, 4.10 (research A4): months before the upgrade, tracked from the GST registration date.
const server = setupServer();
const asked: string[] = [];
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  asked.length = 0;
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
    http.get('/api/compliance/own-dates', () => HttpResponse.json([])),
    http.get('/api/dms/not-seen', () => HttpResponse.json([])),
    http.get('/api/compliance/due', ({ request }) => {
      asked.push(new URL(request.url).search);
      return HttpResponse.json([
        { kind: 'gstr1', period: '2026-10', dueOn: '2026-11-11', filed: null, notRecorded: true },
        { kind: 'gstr3b', period: '2026-10', dueOn: '2026-11-20', filed: { filedOn: '2026-11-18', reference: 'filed outside the ERP', filedByName: 'Accountant' } },
      ]);
    }),
  );
});

it('a month before the upgrade reads Not recorded, with no amount, until a filing is recorded', async () => {
  const { container } = renderApp('/escalations');
  const card = within(await screen.findByRole('region', { name: 'Due dates' }));
  const oct = within(await card.findByRole('listitem', { name: 'GSTR-1 for Oct 2026' }));
  expect(oct.getByText('Not recorded')).toBeTruthy();
  expect(oct.getByRole('button', { name: 'Mark GSTR-1 for Oct 2026 filed' })).toBeTruthy();
  const filed = within(card.getByRole('listitem', { name: 'GSTR-3B for Oct 2026' }));
  expect(filed.queryByText('Not recorded')).toBeNull();
  expect(card.queryByText(/₹/)).toBeNull();
  // The list as tracked: no months are asked for, the server starts from the registration month.
  expect(asked).toEqual(['']);
  expectEachMessageOnce(container);
});
