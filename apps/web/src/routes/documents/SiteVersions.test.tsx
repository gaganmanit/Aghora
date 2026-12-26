import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { makeRouter } from '../../router';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import type { DmsDoc, DmsVersion } from './types';

// Pass 8, 4.5: a drawing marked "send to site" asks the site to press Seen on site, and the office sees who has.
const server = setupServer();
const id = newId(),
  v1 = newId(),
  v2 = newId(),
  projectId = newId(),
  T0 = '2026-12-20T04:00:00.000Z';
type Detail = DmsDoc & { versions: DmsVersion[]; sendToSite: boolean; seenBy: Array<{ name: string; at: string }>; notSeenSince24h: string[]; seenByMe: boolean };
let detail: Detail, me: SessionUser, patched: unknown[], seen: string[];
const version = (vid: string, n: number): DmsVersion => ({ id: vid, version: n, filename: `ground-floor-r${n}.pdf`, mime: 'application/pdf', size: 3, note: n === 2 ? 'Column C4 moved' : null, uploadedBy: newId(), uploadedByName: 'manager user', at: T0 });

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  patched = [];
  seen = [];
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
    currentVersion: 2,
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
    versions: [version(v2, 2), version(v1, 1)],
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

it('the site presses Seen on site for the current version, once', async () => {
  me = { ...user('supervisor'), projectIds: [projectId] };
  open();
  const d = within(await screen.findByRole('dialog'));
  const site = within(await d.findByRole('region', { name: 'On site' }));
  expect(site.getByText(/New versions of this document go to the site/)).toBeTruthy();
  await userEvent.click(site.getByRole('button', { name: 'Seen on site: version 2' }));
  expect(seen).toEqual([v2]);
  expect(await site.findByText(/You marked version 2 seen/)).toBeTruthy();
  expect(site.queryByRole('button', { name: /Seen on site/ })).toBeNull();
  expectEachMessageOnce(document.body);
});

it('the office sees who has seen it and who has not after a day, and a manager turns sending on or off', async () => {
  me = user('manager');
  detail = { ...detail, canEdit: true, sendToSite: false, allowedRoles: [], seenBy: [{ name: 'Ravi', at: T0 }], notSeenSince24h: ['Mohan'] };
  open();
  const d = within(await screen.findByRole('dialog'));
  const site = within(await d.findByRole('region', { name: 'On site' }));
  expect(site.getByText('Ravi')).toBeTruthy();
  expect(site.getByText(/Not seen after 24 hours: Mohan/)).toBeTruthy();
  await userEvent.click(site.getByRole('checkbox', { name: 'Send new versions to the site' }));
  expect(patched).toEqual([{ sendToSite: true }]);
  expect(await site.findByText(/New versions of this document go to the site/)).toBeTruthy();
  expectEachMessageOnce(document.body);
});

it('after turning sending on, the manager adds the revision straight away, with no review step (found in the Pass 8 browser check)', async () => {
  me = user('manager');
  detail = { ...detail, canEdit: true, sendToSite: false, allowedRoles: [] };
  const posted: string[] = [];
  server.use(
    http.post('/api/dms/documents/' + id + '/versions', ({ request }) => {
      posted.push(request.headers.get('if-match') ?? '');
      const v3 = newId();
      detail = { ...detail, currentVersion: 3, versions: [version(v3, 3), ...detail.versions], updatedAt: '2026-12-20T04:00:02.000Z' };
      return HttpResponse.json(version(v3, 3), { status: 201 });
    }),
  );
  open();
  const d = within(await screen.findByRole('dialog'));
  const site = within(await d.findByRole('region', { name: 'On site' }));
  await userEvent.click(site.getByRole('checkbox', { name: 'Send new versions to the site' }));
  expect(await site.findByText(/New versions of this document go to the site/)).toBeTruthy();
  await userEvent.upload(d.getByLabelText('New version file'), new File(['%PDF-1.4'], 'ground-floor-r3.pdf', { type: 'application/pdf' }));
  expect(d.queryByRole('region', { name: 'Document review' })).toBeNull();
  await userEvent.click(d.getByRole('button', { name: 'Add version 3' }));
  expect(posted).toEqual([JSON.stringify('2026-12-20T04:00:01.000Z')]);
});

it("a colleague's change made between the switch's save and the re-read still asks for review (re-review N-2)", async () => {
  me = user('manager');
  detail = { ...detail, canEdit: true, sendToSite: false, allowedRoles: [] };
  const posted: string[] = [];
  server.use(
    http.patch('/api/dms/documents/' + id, async ({ request }) => {
      const body = (await request.json()) as Partial<Detail>;
      patched.push(body);
      const saved = { ...detail, ...body, updatedAt: '2026-12-20T04:00:01.000Z' };
      // Before this user's re-read arrives, a colleague changes the expiry (R1 to R2).
      detail = { ...saved, expiryDate: '2027-03-31', updatedAt: '2026-12-20T04:00:05.000Z' };
      return HttpResponse.json(saved);
    }),
    http.post('/api/dms/documents/' + id + '/versions', ({ request }) => {
      posted.push(request.headers.get('if-match') ?? '');
      return HttpResponse.json(version(newId(), 3), { status: 201 });
    }),
  );
  open();
  const d = within(await screen.findByRole('dialog'));
  const site = within(await d.findByRole('region', { name: 'On site' }));
  await userEvent.click(site.getByRole('checkbox', { name: 'Send new versions to the site' }));
  expect(await site.findByText(/New versions of this document go to the site/)).toBeTruthy();
  await userEvent.upload(d.getByLabelText('New version file'), new File(['%PDF-1.4'], 'ground-floor-r3.pdf', { type: 'application/pdf' }));
  const review = within(await d.findByRole('region', { name: 'Document review' }));
  expect(review.getByText('Document changes need review')).toBeTruthy();
  expect((d.getByRole('button', { name: 'Add version 3' }) as HTMLButtonElement).disabled).toBe(true);
  expect(posted).toEqual([]);
});

it('an accountant sees no switch and no Seen button', async () => {
  me = user('accountant');
  detail = { ...detail, canEdit: true };
  open();
  const d = within(await screen.findByRole('dialog'));
  const site = within(await d.findByRole('region', { name: 'On site' }));
  expect(site.queryByRole('checkbox')).toBeNull();
  expect(site.queryByRole('button', { name: /Seen on site/ })).toBeNull();
});
