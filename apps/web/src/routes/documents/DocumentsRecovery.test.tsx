import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { api, setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import { DMS_KEY, type DmsDoc, type DmsVersion } from './types';
vi.mock('../../api', async (original) => {
  const actual = await original<typeof import('../../api')>();
  return { ...actual, api: vi.fn(actual.api) };
});
const server = setupServer(),
  owner = user('owner'),
  id = newId(),
  v1 = newId(),
  T0 = '2026-12-13T01:00:00.000Z',
  T1 = '2026-12-13T01:00:01.000Z';
const picked = new File([new Uint8Array([1, 2, 3])], 'fictional-renewal.png', { type: 'image/png' });
let detail: DmsDoc & { versions: DmsVersion[] }, patches: number, uploads: number, readStatus: number;
function version(n: number): DmsVersion {
  return {
    id: n === 1 ? v1 : newId(),
    version: n,
    filename: n === 1 ? 'fictional-original.png' : picked.name,
    mime: 'image/png',
    size: 3,
    note: n === 1 ? null : 'Renewed approval',
    uploadedBy: owner.id,
    uploadedByName: owner.name,
    at: T0,
  };
}
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  vi.mocked(api).mockClear();
  let urls = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:dms-${++urls}`);
  detail = {
    id,
    title: 'Fictional approval',
    category: 'company',
    projectId: null,
    projectCode: null,
    projectName: null,
    partyId: null,
    partyName: null,
    folder: 'Approvals',
    description: 'Original description',
    tags: ['fictional'],
    expiryDate: '2026-12-20',
    allowedRoles: [],
    currentVersion: 1,
    archivedAt: null,
    createdBy: owner.id,
    createdByName: owner.name,
    createdAt: T0,
    updatedAt: T0,
    fileId: v1,
    mime: 'image/png',
    size: 3,
    filename: 'fictional-original.png',
    daysToExpiry: 7,
    canEdit: true,
    versions: [version(1)],
  };
  patches = 0;
  uploads = 0;
  readStatus = 200;
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dms/tree', () => HttpResponse.json({ total: 2, expiringSoon: 1, expired: 1, tags: [], categories: [] })),
    http.get('/api/dms/documents', () => HttpResponse.json([detail, { ...detail, id: newId(), title: 'Expired fictional approval', daysToExpiry: -1 }])),
    http.get('/api/dms/documents/' + id, () => (readStatus === 200 ? HttpResponse.json(detail) : new HttpResponse(null, { status: readStatus }))),
    http.get('/api/dms/versions/:id/file', () => new HttpResponse(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })),
    http.patch('/api/dms/documents/' + id, async ({ request }) => {
      patches++;
      detail = { ...detail, ...((await request.json()) as object), updatedAt: T1 };
      return HttpResponse.json(detail);
    }),
    http.post('/api/dms/documents/' + id + '/versions', () => {
      uploads++;
      const v = version(2);
      detail = { ...detail, currentVersion: 2, updatedAt: T1, fileId: v.id, filename: v.filename, versions: [v, ...detail.versions] };
      return HttpResponse.json(v, { status: 201 });
    }),
  );
});
function open(drawer = true) {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: [drawer ? '/documents?doc=' + id : '/documents'] }));
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return qc;
}
async function dialog() {
  return within(await screen.findByRole('dialog'));
}
async function choose() {
  const d = await dialog();
  await userEvent.upload(await d.findByLabelText('New version file'), picked);
  await userEvent.type(d.getByLabelText('Version note'), 'Renewed approval');
  await userEvent.type(d.getByLabelText('New expiry date'), '2027-12-20');
  return d;
}
function writes(method: string) {
  return vi.mocked(api).mock.calls.filter(([, options]) => options?.method === method);
}
it('sends optional new expiry before the file and a quoted original revision on renewal, clearing a selected old preview', async () => {
  open();
  const d = await choose();
  await userEvent.click(d.getByRole('button', { name: 'Add version 2' }));
  await d.findByText('Version 2', { exact: true });
  const call = writes('POST').find(([url]) => url.endsWith('/versions'))!;
  expect(call[1]?.headers).toMatchObject({ 'if-match': JSON.stringify(T0) });
  const body = call[1]?.body as FormData;
  expect(body.get('expiryDate')).toBe('2027-12-20');
  expect(Array.from(body.keys()).indexOf('expiryDate')).toBeLessThan(Array.from(body.keys()).indexOf('file'));
  expect(d.getByLabelText('Version note')).toHaveProperty('value', '');
  expect(d.getByLabelText('New expiry date')).toHaveProperty('value', '');
  expect(await d.findByRole('img', { name: picked.name })).toBeTruthy();
});
it('omits blank renewal expiry to retain the saved date', async () => {
  open();
  const d = await dialog();
  await userEvent.upload(await d.findByLabelText('New version file'), picked);
  await userEvent.click(d.getByRole('button', { name: 'Add version 2' }));
  await waitFor(() => expect(uploads).toBe(1));
  expect((writes('POST')[0]![1]?.body as FormData).has('expiryDate')).toBe(false);
});
it('pins edit revision and keeps local details after a 409 until deliberate GET review', async () => {
  server.use(
    http.patch('/api/dms/documents/' + id, () => {
      patches++;
      detail = { ...detail, title: 'Other tab saved title', updatedAt: T1 };
      return HttpResponse.json({ code: 'DOCUMENT_CHANGED', message: 'Document changed.' }, { status: 409 });
    }),
  );
  open();
  const d = await dialog();
  await userEvent.click(await d.findByRole('button', { name: 'Edit details' }));
  await userEvent.clear(d.getByLabelText('Title'));
  await userEvent.type(d.getByLabelText('Title'), 'My retained title');
  await userEvent.click(d.getByRole('button', { name: 'Save' }));
  await d.findByRole('button', { name: 'Check document' });
  expect(writes('PATCH')[0]![1]?.headers).toMatchObject({ 'if-match': JSON.stringify(T0) });
  expect(d.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  await userEvent.click(d.getByRole('button', { name: 'Check document' }));
  await d.findByRole('button', { name: 'Use reviewed document' });
  expect(patches).toBe(1);
  expect(d.queryByText('Document changed.')).toBeNull();
  expect(d.getByText(/Compare the saved details/)).toBeTruthy();
  expect(d.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
});
it('keeps renewal file, date and note through a temporary read failure and revision changes without blindly saving', async () => {
  const qc = open();
  const d = await choose();
  readStatus = 503;
  await act(async () => {
    await qc.refetchQueries({ queryKey: [...DMS_KEY, 'doc', id] });
  });
  expect(d.getByLabelText('Version note')).toHaveProperty('value', 'Renewed approval');
  expect(d.getByLabelText('New expiry date')).toHaveProperty('value', '2027-12-20');
  await waitFor(() => expect(d.getByRole('button', { name: 'Add version 2' })).toHaveProperty('disabled', true));
  readStatus = 200;
  detail = { ...detail, description: 'Fresh description', updatedAt: T1 };
  await userEvent.click(d.getByRole('button', { name: 'Check document' }));
  await d.findByRole('button', { name: 'Use reviewed document' });
  expect(uploads).toBe(0);
  expect(d.getByLabelText('New version file')).toHaveProperty('files', expect.objectContaining({ length: 1 }));
  await userEvent.click(d.getByRole('button', { name: 'Use reviewed document' }));
  await userEvent.click(d.getByRole('button', { name: 'Add version 2' }));
  await waitFor(() => expect(uploads).toBe(1));
  expect(writes('POST')[0]![1]?.headers).toMatchObject({ 'if-match': JSON.stringify(T1) });
});
it('does not replay a lost version response after GET shows a newer saved version', async () => {
  server.use(
    http.post('/api/dms/documents/' + id + '/versions', () => {
      uploads++;
      const v = version(2);
      detail = { ...detail, currentVersion: 2, updatedAt: T1, versions: [v, ...detail.versions] };
      return new HttpResponse(null, { status: 503 });
    }),
  );
  open();
  const d = await choose();
  await userEvent.click(d.getByRole('button', { name: 'Add version 2' }));
  await userEvent.click(await d.findByRole('button', { name: 'Check document' }));
  await d.findByText('Version upload needs review');
  expect(d.queryByRole('button', { name: 'Use reviewed document' })).toBeNull();
  expect(d.getByLabelText('Version note')).toHaveProperty('value', 'Renewed approval');
  expect(uploads).toBe(1);
});
it.each([403, 404])('hides cached document and actions after a definitive %s read', async (status) => {
  const qc = open();
  const d = await choose();
  readStatus = status;
  await act(async () => {
    await qc.refetchQueries({ queryKey: [...DMS_KEY, 'doc', id] });
  });
  await waitFor(() => expect(d.queryByText('Fictional approval', { exact: true })).toBeNull());
  expect(d.queryByLabelText('New version file')).toBeNull();
  expect(d.queryByRole('button', { name: 'Archive' })).toBeNull();
});
it('does not restore a denied document from cache if the next read is interrupted', async () => {
  const qc = open();
  const d = await choose();
  const key = [...DMS_KEY, 'doc', id];
  const recheck = async (status: number) => {
    readStatus = status;
    await act(async () => {
      await qc.refetchQueries({ queryKey: key });
    });
  };
  await recheck(404);
  await waitFor(() => expect(d.queryByLabelText('New version file')).toBeNull());
  await recheck(503);
  expect(qc.getQueryData(key)).toBeNull();
  expect(d.queryByText(detail.title, { exact: true })).toBeNull();
  expect(d.queryByRole('button', { name: 'Archive' })).toBeNull();
  await recheck(200);
  expect(await d.findByLabelText('New version file')).not.toBeNull();
});
it('pins archive and restore revision and requires review on conflict', async () => {
  server.use(
    http.patch('/api/dms/documents/' + id, () => {
      patches++;
      detail = { ...detail, description: 'Other tab description', updatedAt: T1 };
      return HttpResponse.json({ code: 'DOCUMENT_CHANGED', message: 'Document changed.' }, { status: 409 });
    }),
  );
  open();
  const d = await dialog();
  await userEvent.click(await d.findByRole('button', { name: 'Archive' }));
  await d.findByRole('button', { name: 'Check document' });
  expect(writes('PATCH')[0]![1]?.headers).toMatchObject({ 'if-match': JSON.stringify(T0) });
  expect(patches).toBe(1);
});
it('excludes already expired documents from the expiring-soon filter', async () => {
  open(false);
  await screen.findByLabelText('Open Fictional approval');
  await userEvent.click(screen.getByRole('button', { name: /Expiring in 30 days/ }));
  await waitFor(() => expect(screen.queryByLabelText('Open Expired fictional approval')).toBeNull());
  expect(screen.getByLabelText('Open Fictional approval')).toBeTruthy();
});

it('finishes review of saved details after a lost response without another PATCH', async () => {
  server.use(
    http.patch('/api/dms/documents/' + id, async ({ request }) => {
      patches++;
      detail = { ...detail, ...((await request.json()) as object), updatedAt: T1 };
      return new HttpResponse(null, { status: 503 });
    }),
  );
  open();
  const d = await dialog();
  await userEvent.click(await d.findByRole('button', { name: 'Edit details' }));
  await userEvent.type(d.getByLabelText('Description'), ' local revision');
  await userEvent.click(d.getByRole('button', { name: 'Save' }));
  await userEvent.click(await d.findByRole('button', { name: 'Check document' }));
  await userEvent.click(await d.findByRole('button', { name: 'Finish review' }));
  expect(d.queryByLabelText('Title')).toBeNull();
  expect(patches).toBe(1);
});
it('confirms lost archive then sends restore against the freshly checked revision', async () => {
  server.use(
    http.patch('/api/dms/documents/' + id, async ({ request }) => {
      patches++;
      const body = (await request.json()) as { archived: boolean };
      detail = { ...detail, archivedAt: body.archived ? T1 : null, updatedAt: patches === 1 ? T1 : '2026-12-13T01:00:02.000Z' };
      return patches === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(detail);
    }),
  );
  open();
  const d = await dialog();
  await userEvent.click(await d.findByRole('button', { name: 'Archive' }));
  await userEvent.click(await d.findByRole('button', { name: 'Check document' }));
  await userEvent.click(await d.findByRole('button', { name: 'Finish review' }));
  await userEvent.click(d.getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(patches).toBe(2));
  expect(writes('PATCH')[1]![1]?.headers).toMatchObject({ 'if-match': JSON.stringify(T1) });
});
it('allows explicit upload retry only after GET confirms no new version was saved', async () => {
  server.use(
    http.post('/api/dms/documents/' + id + '/versions', () => {
      uploads++;
      return new HttpResponse(null, { status: 503 });
    }),
  );
  open();
  const d = await choose();
  await userEvent.click(d.getByRole('button', { name: 'Add version 2' }));
  await userEvent.click(await d.findByRole('button', { name: 'Check document' }));
  await userEvent.click(await d.findByRole('button', { name: 'Use reviewed document' }));
  expect(uploads).toBe(1);
  expect(d.getByLabelText('Version note')).toHaveProperty('value', 'Renewed approval');
  await userEvent.click(d.getByRole('button', { name: 'Add version 2' }));
  await waitFor(() => expect(uploads).toBe(2));
  expect(writes('POST').map(([, options]) => options?.headers)).toEqual([{ 'if-match': JSON.stringify(T0) }, { 'if-match': JSON.stringify(T0) }]);
});
