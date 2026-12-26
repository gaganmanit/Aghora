import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import { dprKey, type DprDetail } from './types';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());

// A stateful child isolates the detail page's mount/prop contract. Real form recovery
// has its own tests; remounting this child would lose the same local values and File objects.
vi.mock('./DprForm', () => ({ DprForm: ({ dpr, onCancel }: { dpr?: DprDetail; onCancel?: () => void }) => {
  const [notes, setNotes] = useState(dpr?.notes ?? '');
  const [files, setFiles] = useState<File[]>([]);
  return <div aria-label="Draft editor"><label>Local notes<input value={notes} onChange={e => setNotes(e.target.value)} /></label>
    <label>Local photos<input type="file" onChange={e => setFiles(Array.from(e.target.files ?? []))} /></label>
    {files.map(f => <p key={f.name}>Selected: {f.name} ({f.size})</p>)}
    <p>Editing revision: {dpr?.updatedAt}</p><p>Editing project: {dpr?.projectId}</p><p>Editing status: {dpr?.status}</p>
    <button onClick={onCancel}>Close editor</button></div>;
} }));

const server = setupServer();
const NOW = '2026-12-12T06:00:00.000Z';
const LATER = '2026-12-12T07:00:00.000Z';
let d: DprDetail;
let onRead: (() => Response | Promise<Response>) | undefined;
let qc: QueryClient;
let writes: string[];
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
beforeEach(() => {
  localStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' }); onRead = undefined; writes = [];
  d = { id: newId(), docNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
    reportDate: '2026-12-12', weather: 'clear', weatherNote: null, machinery: null, notes: 'Original saved notes', status: 'draft',
    submittedAt: null, reviewedAt: null, createdAt: NOW, updatedAt: NOW, createdBy: 'me', manpower: [], totalHeadcount: 0, work: [], materials: [], hindrances: [], alignment: [], received: [], issued: [], attachments: [], history: [] };
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('supervisor', 'me'))),
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.post('/api/auth/refresh', () => HttpResponse.json({ accessToken: 'new-t', refreshToken: 'new-r' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dpr/:id', () => onRead ? onRead() : HttpResponse.json(d)),
    http.patch('/api/dpr/:id', ({ request }) => { writes.push(request.method); return HttpResponse.json(d); }),
    http.post('/api/dpr/:id/:action', ({ request }) => { writes.push(request.method); return HttpResponse.json(d); }),
    http.post('/api/files', ({ request }) => { writes.push(request.method); return HttpResponse.json({ id: newId() }); }),
  );
});
function open() {
  qc = testQueryClient(); const router = makeRouter(qc, createMemoryHistory({ initialEntries: [`/dpr/${d.id}`] }));
  return render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
}
async function edit() {
  open(); await userEvent.click(await screen.findByRole('button', { name: 'Edit draft' }));
  await userEvent.clear(screen.getByLabelText('Local notes')); await userEvent.type(screen.getByLabelText('Local notes'), 'Unsaved finishing work');
  const photo = new File(['local photo bytes'], 'local-progress.jpg', { type: 'image/jpeg' });
  await userEvent.upload(screen.getByLabelText('Local photos'), photo);
  return { notes: screen.getByLabelText('Local notes'), input: screen.getByLabelText('Local photos'), photo };
}
async function refresh() { await act(async () => { await qc.invalidateQueries({ queryKey: dprKey(d.id) }); }); }

it.each(['503', 'network'] as const)('retains local draft entries and the exact selected File on background %s, then retries only the read', async failure => {
  const original = await edit(); onRead = () => failure === '503' ? HttpResponse.json({ code: 'TEMPORARY', message: 'Temporarily unavailable' }, { status: 503 }) : HttpResponse.error();
  await refresh();
  await screen.findByText(/Could not refresh this report/);
  expect(screen.getByLabelText('Local notes')).toBe(original.notes); expect(original.notes).toHaveProperty('value', 'Unsaved finishing work');
  expect(screen.getByLabelText('Local photos')).toBe(original.input); expect((original.input as HTMLInputElement).files?.[0]).toBe(original.photo);
  expect(screen.getByText(/Could not refresh this report/)).toBeTruthy();
  onRead = undefined; await userEvent.click(screen.getByRole('button', { name: 'Retry report check' }));
  await waitFor(() => expect(screen.queryByText(/Could not refresh this report/)).toBeNull());
  expect(screen.getByLabelText('Local notes')).toBe(original.notes); expect((original.input as HTMLInputElement).files?.[0]).toBe(original.photo); expect(writes).toEqual([]);
});
it('keeps the editor mounted while the explicit check is still pending', async () => {
  const original = await edit(); onRead = () => HttpResponse.json({ code: 'TEMPORARY' }, { status: 503 }); await refresh();
  await screen.findByRole('button', { name: 'Retry report check' });
  let finish!: (response: Response) => void; onRead = () => new Promise<Response>(resolve => { finish = resolve; });
  await userEvent.click(screen.getByRole('button', { name: 'Retry report check' }));
  expect(screen.getByLabelText('Local notes')).toBe(original.notes);
  await act(async () => { finish(HttpResponse.json(d)); }); expect(writes).toEqual([]);
});
it('preserves the original edit revision when a background read finds a changed draft', async () => {
  const original = await edit(); d = { ...d, updatedAt: LATER, notes: 'Other operator saved this' }; await refresh();
  await screen.findByText('The saved report has changed');
  expect(screen.getByText(`Editing revision: ${NOW}`)).toBeTruthy(); expect(screen.queryByText(`Editing revision: ${LATER}`)).toBeNull();
  expect(screen.getByLabelText('Local notes')).toBe(original.notes); expect(original.notes).toHaveProperty('value', 'Unsaved finishing work');
  expect(screen.getByText('The saved report has changed')).toBeTruthy(); expect(writes).toEqual([]);
});
it('keeps the original draft edit state when server status advances without presenting it as the fresh version', async () => {
  const original = await edit(); d = { ...d, status: 'submitted', updatedAt: LATER, docNo: 'DPR/26-27/0001' }; await refresh();
  await screen.findByText('The saved report has changed');
  expect(screen.getByText('Editing status: draft')).toBeTruthy(); expect(screen.getByText('The saved report has changed')).toBeTruthy();
  expect(screen.getByLabelText('Local notes')).toBe(original.notes); expect((original.input as HTMLInputElement).files?.[0]).toBe(original.photo);
});
it('rejects a different identity returned by a fresh read, retaining local work and its original project', async () => {
  const original = await edit(); onRead = () => HttpResponse.json({ ...d, id: newId(), projectId: newId(), updatedAt: LATER }); await refresh();
  await screen.findByRole('button', { name: 'Retry report check' });
  expect(screen.getByLabelText('Local notes')).toBe(original.notes); expect(screen.getByText(`Editing project: ${PROJECT.id}`)).toBeTruthy();
  expect(qc.getQueryData<DprDetail>(dprKey(d.id))?.id).toBe(d.id); expect(screen.getByRole('button', { name: 'Retry report check' })).toBeTruthy();
});
it.each([401, 403, 404])('hides cached editor and local photos after definitive %s', async status => {
  await edit(); onRead = () => HttpResponse.json({ code: 'DENIED', message: 'Report unavailable' }, { status }); await refresh();
  await waitFor(() => expect(screen.queryByLabelText('Local notes')).toBeNull()); expect(screen.queryByText(/Selected: local-progress/)).toBeNull(); expect(writes).toEqual([]);
});
it.each([503, 404])('fails closed without initial data on %s', async status => {
  onRead = () => HttpResponse.json({ code: 'LOAD_FAILED', message: 'Report could not be loaded' }, { status }); open(); await screen.findByRole('alert'); expect(screen.queryByRole('button', { name: 'Edit draft' })).toBeNull();
});
it('does not render a different identity from an initial GET', async () => {
  onRead = () => HttpResponse.json({ ...d, id: newId() }); open(); await screen.findByRole('alert'); expect(screen.queryByRole('button', { name: 'Edit draft' })).toBeNull();
});
it('starts a deliberate next edit from the latest saved revision after closing the old editor', async () => {
  await edit(); d = { ...d, updatedAt: LATER, notes: 'Saved by colleague' }; await refresh();
  await userEvent.click(screen.getByRole('button', { name: 'Close editor' })); await userEvent.click(screen.getByRole('button', { name: 'Edit draft' }));
  expect(screen.getByText(`Editing revision: ${LATER}`)).toBeTruthy(); expect(screen.getByLabelText('Local notes')).toHaveProperty('value', 'Saved by colleague');
});

it('purges a denied report so a later mount with only a transient failure cannot revive cached access', async () => {
  const view = open(); await userEvent.click(await screen.findByRole('button', { name: 'Edit draft' }));
  const oldQc = qc;
  onRead = () => HttpResponse.json({ code: 'FORBIDDEN', message: 'Report access removed' }, { status: 403 }); await refresh();
  await screen.findByRole('alert'); expect(screen.queryByLabelText('Local notes')).toBeNull();
  expect(oldQc.getQueryData(dprKey(d.id))).toBeUndefined();
  view.unmount(); onRead = () => HttpResponse.json({ code: 'TEMPORARY', message: 'Cannot check report' }, { status: 503 });
  const router = makeRouter(oldQc, createMemoryHistory({ initialEntries: [`/dpr/${d.id}`] }));
  render(<QueryClientProvider client={oldQc}><RouterProvider router={router} /></QueryClientProvider>);
  expect(screen.queryByRole('button', { name: 'Edit draft' })).toBeNull(); await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'Edit draft' })).toBeNull(); expect(writes).toEqual([]);
});

it('submits the displayed revision, then reads a newer draft after a conflict without submitting it', async () => {
  const headers: (string | null)[] = [];
  server.use(http.post('/api/dpr/:id/submit', ({ request }) => {
    headers.push(request.headers.get('if-match'));
    d = { ...d, updatedAt: LATER, notes: 'Updated during site review' };
    return HttpResponse.json({ code: 'DPR_CHANGED', message: 'Check changes first' }, { status: 409 });
  }));
  open();
  await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));
  await screen.findByText('Check changes first');
  expect(headers).toEqual([JSON.stringify(NOW)]);
  await screen.findByText('Updated during site review');
  expect(qc.getQueryData<DprDetail>(dprKey(d.id))?.status).toBe('draft');
  expect(headers).toHaveLength(1);
});
