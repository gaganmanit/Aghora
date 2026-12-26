import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 8, 3.8: the site's stage plan, with late stages marked, on a supervisor's phone. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const WO = newId();
const plan = {
  project: { id: PROJECT.id, code: PROJECT.code, name: PROJECT.name },
  today: '2026-12-22',
  rows: [
    { workOrderId: WO, workOrderNo: 'WO/26-27/00003', contractorName: 'Gupta Masonry', name: 'Plinth complete', dueDate: '2026-12-01', achievedOn: '2026-12-05', daysLate: 4 },
    { workOrderId: WO, workOrderNo: 'WO/26-27/00003', contractorName: 'Gupta Masonry', name: 'First floor slab', dueDate: '2026-12-15', achievedOn: null, daysLate: 7 },
    { workOrderId: WO, workOrderNo: 'WO/26-27/00003', contractorName: 'Gupta Masonry', name: 'Roof', dueDate: '2027-02-15', achievedOn: null, daysLate: null },
  ],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/projects/${PROJECT.id}/stage-plan`, () => HttpResponse.json(plan)),
  );
});

it('lists each stage with its due date and how late it is', async () => {
  const { container } = renderApp('/stage-plan');
  const list = await screen.findByRole('list', { name: 'Stages' });
  const items = within(list).getAllByRole('listitem');
  expect(items).toHaveLength(3);
  expect(within(items[0]!).getByText('Done 5 Dec, 4 days late')).toBeTruthy();
  expect(within(items[1]!).getByText('7 days late')).toBeTruthy();
  expect(within(items[2]!).getByText('Due 15 Feb')).toBeTruthy();
  expect(within(items[1]!).getByText('Gupta Masonry · WO/26-27/00003')).toBeTruthy();
  expect(container.textContent).not.toMatch(/₹/);
  expectEachMessageOnce(container);
});
