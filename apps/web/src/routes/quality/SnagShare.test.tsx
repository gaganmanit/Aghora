import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { SnagRow } from './types';

// Pass 8, 4.4 (research QA2): the supervisor sends a contractor their open snags on WhatsApp.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const RAM = newId();
const me = { ...user('supervisor'), name: 'Ramesh', projectIds: [PROJECT.id] };
let notified: unknown;
let rows: SnagRow[];
const row = (description: string, contractorId: string, name: string, notifiedAt: string | null = null): SnagRow => ({
  id: newId(), docNo: `SNG/26-27/${description.length}`, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, unit: 'Flat 302', location: 'Kitchen', description,
  category: 'tiling', severity: 'minor', assigneeType: 'contractor', assigneeUserId: null, assigneeContractorId: contractorId, assigneeName: name, dueDate: '2026-12-28', status: 'open',
  closedAt: null, createdBy: newId(), createdAt: '2026-12-20T05:00:00.000Z', updatedAt: '2026-12-20T05:00:00.000Z', overdue: false, photoCount: 1,
  notifiedAt, notifiedByName: notifiedAt ? 'Ramesh' : null,
} as SnagRow);

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  notified = undefined;
  rows = [row('Tile hollow near sink', RAM, 'Fictional Ram Tiles'), row('Grout missing in bath', RAM, 'Fictional Ram Tiles'), row('Tap leaking', newId(), 'Fictional Shyam Plumbing')];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/snags', () => HttpResponse.json(rows)),
    http.get('/api/snags/share-text', ({ request }) => {
      const q = new URL(request.url).searchParams;
      expect(q.get('contractorId')).toBe(RAM);
      expect(q.get('projectId')).toBe(PROJECT.id);
      return HttpResponse.json({ text: 'Snag list for Fictional Ram Tiles at Shivaji Nagar Villa (P001), 2 open:\n1. SNG …', phone: '9876500022', count: 2 });
    }),
    http.post('/api/snags/notified', async ({ request }) => {
      notified = await request.json();
      rows = rows.map((r) => (r.assigneeContractorId === RAM ? { ...r, notifiedAt: '2026-12-22T06:00:00.000Z', notifiedByName: 'Ramesh' } : r));
      return HttpResponse.json({ count: 2, notifiedAt: '2026-12-22T06:00:00.000Z' });
    }),
  );
});

it("opens the contractor's number", async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const { container } = renderApp('/snags');
  await screen.findByText('Tile hollow near sink');
  expect(screen.queryByRole('button', { name: /on WhatsApp/ })).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText('Contractor'), RAM);
  await userEvent.click(screen.getByRole('button', { name: 'Send Fictional Ram Tiles their 2 snags on WhatsApp' }));
  await waitFor(() => expect(open).toHaveBeenCalled());
  expect(String(open.mock.calls[0]![0])).toMatch(/^https:\/\/wa\.me\/919876500022\?text=Snag%20list%20for%20Fictional%20Ram%20Tiles/);
  await waitFor(() => expect(notified).toEqual({ projectId: PROJECT.id, contractorId: RAM }));
  expect(await screen.findByText(/Sent on WhatsApp 22 Dec 2026 by Ramesh/)).toBeTruthy();
  expectEachMessageOnce(container);
  open.mockRestore();
});
