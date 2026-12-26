import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

// Pass 10, 4.8 (research D2): the project file lists each record, Filed with a link or Missing.
const server = setupServer();
let me: SessionUser;
const docId = newId();
const handoverId = newId();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get(`/api/projects/${PROJECT.id}/file`, () =>
      HttpResponse.json([
        { key: `handover:${handoverId}:signed_certificate`, label: 'Signed handover certificate Villa', state: 'filed', link: `/documents?doc=${docId}` },
        { key: `handover:${handoverId}:test_records`, label: 'Test records Villa', state: 'missing', link: `/handover/${handoverId}` },
        { key: 'drawings', label: 'Drawings', state: 'filed', link: `/documents?doc=${docId}`, count: 3 },
        { key: 'approvals', label: 'Approvals & NOC', state: 'missing', link: null, count: 0 },
      ]),
    ),
  );
});

it('lists each record as Filed with a link, or Missing', async () => {
  me = user('manager');
  const { container } = renderApp(`/projects/${PROJECT.id}/file`);
  const cert = within(await screen.findByRole('listitem', { name: 'Signed handover certificate Villa' }));
  expect(cert.getByText('Filed')).toBeTruthy();
  expect(cert.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe(`/documents?doc=${docId}`);
  const tests = within(screen.getByRole('listitem', { name: 'Test records Villa' }));
  expect(tests.getByText('Missing')).toBeTruthy();
  expect(tests.getByRole('link', { name: 'Add' }).getAttribute('href')).toBe(`/handover/${handoverId}`);
  expect(screen.getByText('Drawings (3)')).toBeTruthy();
  expect(within(screen.getByRole('listitem', { name: 'Approvals & NOC' })).queryByRole('link')).toBeNull();
  expect(screen.getByText('2 of 4 missing')).toBeTruthy();
  expectEachMessageOnce(container);
});
