import { createHash, webcrypto } from 'node:crypto';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError, setTokens, type ApiInit } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { UploadDialog } from './parts';

vi.mock('../../api', async original => { const actual = await original<typeof import('../../api')>(); return { ...actual, api: vi.fn(actual.api) }; });
const server = setupServer(), owner = user('owner'), documentId = newId();
const picked = new File(['%PDF-1.4 DMS_PRIVATE_FILE_BYTES'], 'fictional-policy.pdf', { type: 'application/pdf' });
const key = 'aghora.dms-upload.v1.' + owner.id;
let originalApi: typeof api, actor: typeof owner, projects: typeof PROJECT[], failProjects: boolean;
let posts: FormData[], saved: boolean, lookupReads: number, mode: 'committed' | 'absent' | 'reject', receipt: { id: string; createdBy: string; requestId: string; currentVersion: number; title: string } | null;
let view: ReturnType<typeof render>;
beforeAll(async () => { originalApi = (await vi.importActual<typeof import('../../api')>('../../api')).api; server.listen({ onUnhandledFrame: 'error' }); });
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  vi.stubGlobal('crypto', webcrypto);
  actor = owner; projects = [PROJECT]; failProjects = false; posts = []; saved = false; lookupReads = 0; mode = 'committed'; receipt = null;
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)),
    http.get('/api/projects', () => failProjects ? HttpResponse.json({ code: 'OFFLINE', message: 'Site read interrupted' }, { status: 503 }) : HttpResponse.json(projects)),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/dms/documents/requests/:id', ({ request, params }) => {
      lookupReads++;
      expect(new URL(request.url).searchParams.get('expectedOperatorId')).toBe(actor.id);
      return saved && receipt && receipt.requestId === params.id ? HttpResponse.json(receipt) : HttpResponse.json({ code: 'DOCUMENT_REQUEST_NOT_FOUND', message: 'No visible document' }, { status: 404 });
    }),
  );
  vi.mocked(api).mockImplementation(async function<T>(path: string, init?: ApiInit): Promise<T> {
    if (path !== '/api/dms/documents' || init?.method !== 'POST') return originalApi<T>(path, init);
    const form = init.body as FormData; posts.push(form);
    if (mode === 'reject') throw new ApiError(422, 'INVALID_DOCUMENT', 'Correct the document title');
    if (!receipt) receipt = { id: documentId, createdBy: actor.id, requestId: String(form.get('requestId')), currentVersion: 1, title: 'Original approval' };
    if (mode === 'committed' || posts.length > 1) saved = true;
    if (posts.length === 1) throw new ApiError(503, 'OFFLINE', 'Upload response interrupted');
    return receipt as T;
  });
});
function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })) {
  const onSaved = vi.fn(), onClose = vi.fn();
  view = render(<QueryClientProvider client={client}><UploadDialog place={{ category: 'project', entityId: PROJECT.id }} onClose={onClose} onSaved={onSaved} /></QueryClientProvider>);
  return { client, onSaved, onClose };
}
async function fill() {
  await userEvent.upload(await screen.findByLabelText('File'), picked);
  await userEvent.type(screen.getByLabelText('Title'), 'Keep original approval');
  await userEvent.type(screen.getByLabelText('Sub-folder'), 'Insurance');
  await userEvent.type(screen.getByLabelText('Description'), 'Do not lose original metadata');
  fireEvent.change(screen.getByLabelText('Expiry date'), { target: { value: '2027-03-31' } });
}
async function failed() {
  const mounted = mount(); await fill();
  await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  await screen.findByText('Was the document saved?');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check saved document' })).toHaveProperty('disabled', false));
  return mounted;
}

it('retains the real file and frozen metadata after a lost response, then opens the current renewed document without uploading again', async () => {
  const { onSaved } = await failed();
  expect(posts[0]!.get('file')).toBe(picked);
  expect(Array.from(posts[0]!.keys())).toEqual(['meta', 'requestId', 'expectedOperatorId', 'file']);
  expect(posts[0]!.get('expectedOperatorId')).toBe(owner.id);
  expect(String(posts[0]!.get('requestId'))).toMatch(/^[a-f0-9-]{36}$/);
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Keep original approval');
  expect(screen.getByLabelText('Title')).toHaveProperty('disabled', true);
  expect(screen.getByText(picked.name)).toBeTruthy();
  expect(sessionStorage.getItem(key)).not.toContain('DMS_PRIVATE_FILE_BYTES');
  receipt = { ...receipt!, currentVersion: 2, title: 'Renewed current policy' };
  await userEvent.click(screen.getByRole('button', { name: 'Check saved document' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith(documentId));
  expect(posts).toHaveLength(1); expect(lookupReads).toBe(1); expect(sessionStorage.getItem(key)).toBeNull();
  expect(receipt.currentVersion).toBe(2); expect(receipt.title).toBe('Renewed current policy');
});

it('retries only after an explicit invisible/absent lookup, preserving the same request, metadata and File object', async () => {
  mode = 'absent'; const { onSaved } = await failed();
  await userEvent.click(screen.getByRole('button', { name: 'Check saved document' }));
  const retry = await screen.findByRole('button', { name: 'Retry this upload' });
  expect(posts).toHaveLength(1); expect(screen.getByLabelText('Description')).toHaveProperty('value', 'Do not lose original metadata');
  await userEvent.click(retry);
  await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith(documentId));
  expect(posts).toHaveLength(2);
  for (const field of ['meta', 'requestId', 'expectedOperatorId']) expect(posts[1]!.get(field)).toEqual(posts[0]!.get(field));
  expect(posts[1]!.get('file')).toBe(picked);
});

it('blocks synchronous duplicate clicks before hashing or checking the operator', async () => {
  const { onSaved } = mount(); await fill();
  const button = screen.getByRole('button', { name: 'Upload' });
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  await screen.findByText('Was the document saved?');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check saved document' })).toHaveProperty('disabled', false));
  expect(posts).toHaveLength(1); expect(onSaved).not.toHaveBeenCalled();
});

it('preserves the selected file and typed details through a background project read failure and repairs the same dialog on checking', async () => {
  mode = 'absent'; const { client, onSaved } = await failed();
  failProjects = true;
  await act(async () => { await client.refetchQueries({ queryKey: ['projects'] }); });
  expect(screen.getByText(picked.name)).toBeTruthy();
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Keep original approval');
  expect(screen.getByLabelText('Description')).toHaveProperty('value', 'Do not lose original metadata');
  failProjects = false;
  await userEvent.click(screen.getByRole('button', { name: 'Check saved document' }));
  const retry = await screen.findByRole('button', { name: 'Retry this upload' });
  await waitFor(() => expect(retry).toHaveProperty('disabled', false));
  await userEvent.click(retry);
  await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith(documentId));
  expect(posts[1]!.get('file')).toBe(picked);
});

it('checks the operator before lookup, hides the previous operator’s file and metadata and never sends it under another account', async () => {
  const { client, onSaved } = await failed(); actor = user('owner');
  await userEvent.click(screen.getByRole('button', { name: 'Check saved document' }));
  await screen.findByText(/different login|site access or role changed|signed in as someone else/i);
  expect(screen.queryByLabelText('Title')).toBeNull(); expect(screen.queryByText(picked.name)).toBeNull();
  expect(posts).toHaveLength(1); expect(lookupReads).toBe(0); expect(onSaved).not.toHaveBeenCalled();
  await act(async () => { client.setQueryData(['me'], actor); });
  await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
  expect(sessionStorage.getItem(key)).toContain('Keep original approval');
});

it('keeps a pending upload private after site loss and restores its file when access returns', async () => {
  mode = 'absent'; const { onSaved } = await failed(); projects = [];
  await userEvent.click(screen.getByRole('button', { name: 'Check saved document' }));
  await screen.findByText(/no longer have access to the site/i);
  expect(screen.queryByText(picked.name)).toBeNull(); expect(screen.queryByLabelText('Title')).toBeNull();
  expect(posts).toHaveLength(1); expect(lookupReads).toBe(0);
  projects = [PROJECT];
  await userEvent.click(screen.getByRole('button', { name: 'Check saved document' }));
  const retry = await screen.findByRole('button', { name: 'Retry this upload' });
  await waitFor(() => expect(retry).toHaveProperty('disabled', false));
  expect(screen.getByText(picked.name)).toBeTruthy();
  await userEvent.click(retry);
  await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith(documentId));
  expect(posts[1]!.get('file')).toBe(picked);
});

it('retains a pending File in memory across same-tab dialog remount without persisting its bytes', async () => {
  mode = 'absent'; const first = await failed(); view.unmount();
  const second = mount(first.client);
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved document' }));
  const retry = await screen.findByRole('button', { name: 'Retry this upload' });
  expect(screen.getByText(picked.name)).toBeTruthy(); expect(sessionStorage.getItem(key)).not.toContain('DMS_PRIVATE_FILE_BYTES');
  await userEvent.click(retry);
  await waitFor(() => expect(second.onSaved).toHaveBeenCalledExactlyOnceWith(documentId));
  expect(posts[1]!.get('file')).toBe(picked);
});

it('keeps identity mismatches unconfirmed rather than accepting an unrelated document', async () => {
  const { onSaved } = await failed(); receipt = { ...receipt!, createdBy: newId() };
  await userEvent.click(screen.getByRole('button', { name: 'Check saved document' }));
  await screen.findByText(/unexpected answer/i);
  expect(onSaved).not.toHaveBeenCalled(); expect(posts).toHaveLength(1); expect(sessionStorage.getItem(key)).not.toBeNull();
});


it('keeps the private request after a failed preflight without submitting, then allows explicit lookup and exact retry', async () => {
  mode = 'absent'; mount(); await fill(); failProjects = true;
  await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
  await screen.findByText('Was the document saved?');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check saved document' })).toHaveProperty('disabled', false));
  expect(posts).toHaveLength(0); expect(sessionStorage.getItem(key)).not.toBeNull();
  expect(screen.getByText(picked.name)).toBeTruthy();
  failProjects = false;
  await userEvent.click(screen.getByRole('button', { name: 'Check saved document' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Retry this upload' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.get('file')).toBe(picked);
});

it('allows correction after a definitive creation rejection while retaining the selected File and typed details', async () => {
  mode = 'reject'; mount(); await fill();
  await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
  await screen.findByText('Correct the document title');
  await waitFor(() => expect(screen.getByLabelText('Title')).toHaveProperty('disabled', false));
  expect(sessionStorage.getItem(key)).toBeNull(); expect(screen.getByText(picked.name)).toBeTruthy();
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Keep original approval');
  expect(screen.getByRole('button', { name: 'Upload' })).toHaveProperty('disabled', false);
});

it('hides cached details on definitive background site access loss and does not revive them after a transient error', async () => {
  const { client } = await failed();
  server.use(http.get('/api/projects', () => HttpResponse.json({ code: 'FORBIDDEN', message: 'Site unavailable' }, { status: 403 })));
  await act(async () => { await client.refetchQueries({ queryKey: ['projects'] }); });
  await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
  expect(screen.queryByText(picked.name)).toBeNull();
  server.use(http.get('/api/projects', () => HttpResponse.json({ code: 'OFFLINE', message: 'Site interrupted' }, { status: 503 })));
  await act(async () => { await client.refetchQueries({ queryKey: ['projects'] }); });
  expect(screen.queryByText(picked.name)).toBeNull(); expect(sessionStorage.getItem(key)).not.toBeNull();
});

it('requires the exact original file after a reload without persisting bytes or automatically resending', async () => {
  const requestId = newId();
  sessionStorage.setItem(key, JSON.stringify({ version: 1, actorId: owner.id, requestId,
    meta: { title: 'Reloaded fictional policy', category: 'project', projectId: PROJECT.id, partyId: null, folder: null, description: null, tags: [], expiryDate: null, allowedRoles: [] },
    file: { filename: picked.name, mime: picked.type, size: picked.size, sha256: createHash('sha256').update('%PDF-1.4 DMS_PRIVATE_FILE_BYTES').digest('hex') } }));
  mount(); await userEvent.click(await screen.findByRole('button', { name: 'Check saved document' }));
  const retry = await screen.findByRole('button', { name: 'Retry this upload' });
  expect(retry).toHaveProperty('disabled', true);
  const original = await screen.findByLabelText('Reselect original file');
  await userEvent.upload(original, new File(['X'.repeat(picked.size)], picked.name, { type: picked.type }));
  await screen.findByText(/does not match the original upload/);
  expect(retry).toHaveProperty('disabled', true); expect(posts).toHaveLength(0);
  await userEvent.upload(original, picked);
  await waitFor(() => expect(retry).toHaveProperty('disabled', false));
  expect(posts).toHaveLength(0);
  await userEvent.click(retry); await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.get('requestId')).toBe(requestId); expect(posts[0]!.get('file')).toBe(picked);
});


it('keeps a visible recovery entry after closing and remounting the documents page without exposing stored metadata', async () => {
  await failed(); view.unmount();
  server.use(
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dms/tree', () => HttpResponse.json({ total: 0, expiringSoon: 0, expired: 0, tags: [], categories: [] })),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = makeRouter(client, createMemoryHistory({ initialEntries: ['/documents'] }));
  view = render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  const review = await screen.findByRole('button', { name: 'Review saved upload' });
  expect(screen.queryByText(picked.name)).toBeNull();
  await userEvent.click(review);
  expect(await screen.findByRole('button', { name: 'Check saved document' })).toBeTruthy();
  expect(posts).toHaveLength(1);
});


it('lets an authorised supervisor choose the project before creating a new upload', async () => {
  actor = { ...user('supervisor'), projectIds: [PROJECT.id] };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  view = render(<QueryClientProvider client={client}><UploadDialog place={{}} onClose={() => {}} onSaved={() => {}} /></QueryClientProvider>);
  expect(await screen.findByRole('combobox', { name: /^Project/ })).toBeTruthy();
  await screen.findByRole('option', { name: PROJECT.code + ' ' + PROJECT.name });
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /^Project/ }), PROJECT.id);
  expect(screen.getByRole('combobox', { name: /^Project/ })).toHaveProperty('value', PROJECT.id);
  expect(screen.getByLabelText('File')).toBeTruthy();
});
