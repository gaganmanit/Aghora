import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { makeRouter } from '../../router';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import type { DmsDoc, DmsVersion } from './types';

// Pass 9, 4.6 (research D2): a version of a drawing goes to a contractor on WhatsApp, and the share is recorded.
const server = setupServer();
const id = newId(),
  v1 = newId(),
  v2 = newId(),
  v3 = newId(),
  contractorId = newId(),
  projectId = newId(),
  T0 = '2026-12-20T04:00:00.000Z';
type Detail = DmsDoc & { versions: DmsVersion[]; sendToSite: boolean; seenBy: Array<{ name: string; at: string }>; notSeenSince24h: string[]; seenByMe: boolean };
let detail: Detail, me: SessionUser, patched: unknown[], seen: string[], shares: Array<{ n: string; body: unknown }>;
const version = (vid: string, n: number): DmsVersion => ({ id: vid, version: n, filename: `ground-floor-r${n}.pdf`, mime: 'application/pdf', size: 3, note: n === 2 ? 'Column C4 moved' : null, uploadedBy: newId(), uploadedByName: 'manager user', at: T0 });

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'canShare');
  Reflect.deleteProperty(navigator, 'share');
});
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  patched = [];
  seen = [];
  shares = [];
  detail = {
    id,
    title: 'Ground floor plan',
    category: 'project',
    projectId,
    projectCode: 'P-01',
    projectName: 'Shanti Nagar',
    partyId: null,
    partyName: null,
    folder: 'Drawings',
    description: null,
    tags: [],
    expiryDate: null,
    allowedRoles: ['manager', 'supervisor'],
    currentVersion: 3,
    archivedAt: null,
    createdBy: newId(),
    createdByName: 'manager user',
    createdAt: T0,
    updatedAt: T0,
    fileId: v2,
    mime: 'application/pdf',
    size: 3,
    filename: 'ground-floor-r2.pdf',
    daysToExpiry: null,
    canEdit: false,
    versions: [version(v3, 3), version(v2, 2), version(v1, 1)],
    sendToSite: true,
    seenBy: [],
    notSeenSince24h: [],
    seenByMe: false,
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dms/tree', () => HttpResponse.json({ total: 1, expiringSoon: 0, expired: 0, tags: [], categories: [] })),
    http.get('/api/dms/documents', () => HttpResponse.json([detail])),
    http.get('/api/dms/documents/' + id, () => HttpResponse.json(detail)),
    http.get('/api/dms/versions/:id/file', () => new HttpResponse(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/pdf' } })),
    http.get('/api/site/contractors', () => HttpResponse.json([{ id: contractorId, name: 'Ram Civil Works', trade: 'civil' }])),
    http.post('/api/dms/documents/:id/versions/:n/shared', async ({ params, request }) => {
      shares.push({ n: String(params.n), body: await request.json() });
      return HttpResponse.json({ ok: true }, { status: 201 });
    }),
    http.post('/api/dms/versions/:vid/seen', ({ params }) => {
      seen.push(params.vid as string);
      detail = { ...detail, seenByMe: true, seenBy: [{ name: me.name, at: T0 }] };
      return HttpResponse.json({ versionId: params.vid, seenAt: T0 });
    }),
    http.patch('/api/dms/documents/' + id, async ({ request }) => {
      const body = (await request.json()) as Partial<Detail>;
      patched.push(body);
      detail = { ...detail, ...body, updatedAt: '2026-12-20T04:00:01.000Z' };
      return HttpResponse.json(detail);
    }),
  );
});

function open() {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/documents?doc=' + id] }));
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

it('shares the file itself', async () => {
  me = { ...user('supervisor'), projectIds: [projectId] };
  const shared: ShareData[] = [];
  Object.assign(navigator, { canShare: () => true, share: vi.fn(async (d: ShareData) => void shared.push(d)) });
  open();
  const d = within(await screen.findByRole('dialog', { name: 'Ground floor plan' }));
  await userEvent.click(await d.findByRole('button', { name: 'Share version 3 on WhatsApp' }));
  const share = within(await screen.findByRole('dialog', { name: 'Share version 3' }));
  await userEvent.selectOptions(await share.findByLabelText(/Shared with/), 'Ram Civil Works');
  await userEvent.click(share.getByRole('button', { name: 'Share on WhatsApp' }));
  await waitFor(() => expect(shares).toEqual([{ n: '3', body: { contractorId } }]));
  expect(shared).toHaveLength(1);
  expect(shared[0]!.files![0]!.name).toBe('ground-floor-r3.pdf');
  expect(shared[0]!.files![0]!.type).toBe('application/pdf');
  expect(shared[0]!.text).toBe('Ground floor plan, version 3');
  expectEachMessageOnce(document.body);
});

it('falls back to text naming the version', async () => {
  me = user('manager');
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:plan'), revokeObjectURL: vi.fn() });
  const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
  open();
  const d = within(await screen.findByRole('dialog', { name: 'Ground floor plan' }));
  await userEvent.click(await d.findByRole('button', { name: 'Share version 3 on WhatsApp' }));
  const share = within(await screen.findByRole('dialog', { name: 'Share version 3' }));
  await userEvent.click(share.getByRole('button', { name: 'Share on WhatsApp' }));
  await waitFor(() => expect(opened).toHaveBeenCalled());
  const href = String(opened.mock.calls[0]![0]);
  expect(href.startsWith('https://wa.me/?text=')).toBe(true);
  expect(decodeURIComponent(href.split('text=')[1]!)).toContain('version 3');
  await waitFor(() => expect(shares).toEqual([{ n: '3', body: {} }]));
});

it('a supervisor gets no share button on a document not sent to site', async () => {
  me = { ...user('supervisor'), projectIds: [projectId] };
  detail = { ...detail, sendToSite: false };
  open();
  const d = within(await screen.findByRole('dialog', { name: 'Ground floor plan' }));
  await d.findByText('ground-floor-r3.pdf', { selector: 'span' });
  expect(d.queryByRole('button', { name: /on WhatsApp/ })).toBeNull();
});
