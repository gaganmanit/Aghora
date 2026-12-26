import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { uploadAttachment } from '../../components/Attachments';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import { todayIst, type Attachment } from '../../workflow';
import { WastageForm } from './WastageForm';
import { docKey, type WastageDetail } from './types';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());
vi.mock('../../components/Attachments', async (original) => ({
  ...(await original<typeof import('../../components/Attachments')>()),
  uploadAttachment: vi.fn((await original<typeof import('../../components/Attachments')>()).uploadAttachment),
}));
const server = setupServer(),
  owner = user('owner'),
  id = newId(),
  itemId = newId(),
  T0 = '2026-12-13T01:00:00.000Z';
const a = new File([new Uint8Array([1, 2, 3])], 'fictional-a.jpg', { type: 'image/jpeg' });
const b = new File([new Uint8Array([4, 5, 6])], 'fictional-b.jpg', { type: 'image/jpeg' });
let report: WastageDetail & { updatedAt: string }, patches: Record<string, unknown>[], creates: number, uploads: number, submits: number, reads: number;
let mode: 'reject' | 'lost' | 'ok' | 'partial', readFails: boolean, blobDifferent: boolean, uploadStatus: number;
const file = (f = a): Attachment => ({ id: newId(), filename: f.name, size: f.size, mime: f.type, uploadedBy: owner.id, at: T0 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  vi.mocked(uploadAttachment).mockClear();
  let urls = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:wastage-${++urls}`);
  report = {
    id,
    docNo: null,
    projectId: PROJECT.id,
    projectCode: PROJECT.code,
    projectName: PROJECT.name,
    wastageDate: todayIst(),
    itemId,
    itemCode: 'FICTIONAL',
    itemName: 'Fictional cement',
    uom: 'bag',
    qty: '2.000',
    reason: 'handling',
    note: 'Original note',
    contractorId: null,
    contractorName: null,
    valueIsEstimate: true,
    status: 'draft',
    journalEntryId: null,
    createdBy: owner.id,
    createdAt: T0,
    updatedAt: T0,
    onHandQty: '120.000',
    recovery: null,
    attachments: [],
    history: [],
  };
  patches = [];
  creates = 0;
  uploads = 0;
  submits = 0;
  reads = 0;
  mode = 'reject';
  readFails = false;
  blobDifferent = false;
  uploadStatus = 503;
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/stock/balances', () =>
      HttpResponse.json([{ projectId: PROJECT.id, itemId, itemCode: 'FICTIONAL', itemName: 'Fictional cement', uom: 'bag', qty: '120.000' }]),
    ),
    http.get('/api/site/contractors', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/wastage/' + id, () => {
      reads++;
      return readFails ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(report);
    }),
    http.post('/api/wastage', async ({ request }) => {
      creates++;
      const body = (await request.json()) as object;
      report = { ...report, ...body };
      return HttpResponse.json(report, { status: 201 });
    }),
    http.patch('/api/wastage/' + id, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      report = { ...report, ...body, updatedAt: `2026-12-13T01:00:${String(patches.length).padStart(2, '0')}.000Z` };
      return HttpResponse.json(report);
    }),
    http.post('/api/files', () => {
      uploads++;
      if (mode === 'reject' || (mode === 'partial' && uploads === 2)) return new HttpResponse(null, { status: uploadStatus });
      const saved = file(uploads === 1 ? a : b);
      report = { ...report, attachments: [...report.attachments, saved] };
      return mode === 'lost' ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(saved, { status: 201 });
    }),
    http.get('/api/files/:id', () => new HttpResponse(new Uint8Array(blobDifferent ? [9, 9, 9] : [1, 2, 3]))),
    http.post('/api/wastage/' + id + '/submit', () => {
      submits++;
      report = { ...report, status: 'submitted' };
      return HttpResponse.json(report);
    }),
  );
});
function mount(existing = true) {
  const qc = testQueryClient(),
    onDone = vi.fn();
  qc.setQueryData(['me'], owner);
  const view = render(
    <QueryClientProvider client={qc}>
      <WastageForm initial={existing ? report : undefined} onDone={onDone} />
    </QueryClientProvider>,
  );
  return { qc, onDone, ...view };
}
async function selectPhotos(two = false) {
  await screen.findByRole('option', { name: /Fictional cement/ });
  await userEvent.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, two ? [a, b] : a);
}
async function check() {
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved wastage' }));
}
async function resume() {
  await check();
  await userEvent.click(await screen.findByRole('button', { name: 'Continue saved wastage' }));
}
async function failed() {
  const state = mount();
  await selectPhotos();
  await userEvent.type(screen.getByLabelText('What happened'), ' local edits');
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(uploads).toBe(1));
  return state;
}
it('locks acknowledged photos on an existing draft and resumes only remaining files with stable upload keys', async () => {
  const { onDone } = mount();
  await selectPhotos(true);
  mode = 'partial';
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(uploads).toBe(2));
  expect(screen.queryByRole('button', { name: 'Remove photo 1' })).toBeNull();
  expect(screen.getByRole('img', { name: 'Photo 2' })).toBeTruthy();
  await resume();
  mode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  const calls = vi.mocked(uploadAttachment).mock.calls;
  expect(calls.map((c) => c[2])).toEqual([a, b, b]);
  expect(calls[0]![3]).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls[1]![3]).toBe(calls[2]![3]);
  expect(report.attachments).toHaveLength(2);
  expect(creates).toBe(0);
});
it('checks a lost upload response and accepts exact bytes only after explicit Continue', async () => {
  mode = 'lost';
  const { onDone } = await failed();
  await check();
  await screen.findByRole('button', { name: 'Continue saved wastage' });
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
  await userEvent.click(screen.getByRole('button', { name: 'Continue saved wastage' }));
  mode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  expect(uploads).toBe(1);
  expect(submits).toBe(1);
});
it('keeps a different-byte saved attachment in review without re-sending files', async () => {
  mode = 'lost';
  await failed();
  blobDifferent = true;
  await check();
  await screen.findByText('Photo upload needs review');
  expect(screen.queryByRole('button', { name: 'Continue saved wastage' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open saved wastage' }).getAttribute('target')).toBe('_blank');
  expect(screen.getByRole('link', { name: 'Save photo 1' })).toBeTruthy();
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
});
it.each([413, 415, 422])('allows replacing a definitively rejected %s photo after a safe read', async (status) => {
  uploadStatus = status;
  await failed();
  await resume();
  expect(screen.getByRole('button', { name: 'Remove photo 1' })).toHaveProperty('disabled', false);
  await userEvent.click(screen.getByRole('button', { name: 'Remove photo 1' }));
  await userEvent.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, b);
  // Photos are shrunk before they are shown, so the new one appears a moment later.
  expect(await screen.findByRole('img', { name: 'Photo 1' })).toBeTruthy();
  expect(uploads).toBe(1);
  const rejectedKey = vi.mocked(uploadAttachment).mock.calls[0]![3];
  mode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(submits).toBe(1));
  expect(vi.mocked(uploadAttachment).mock.calls[1]![2]).toBe(b);
  expect(vi.mocked(uploadAttachment).mock.calls[1]![3]).not.toBe(rejectedKey);
});
it('preserves existing draft fields and Files across cached detail read failure and recovery', async () => {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: [`/stock-control/wastage/${id}/edit`] }));
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await selectPhotos();
  await userEvent.type(screen.getByLabelText('What happened'), ' unsaved local detail');
  readFails = true;
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('wastage', id) });
  });
  expect(screen.getByLabelText('What happened')).toHaveProperty('value', 'Original note unsaved local detail');
  expect(screen.getByRole('img', { name: 'Photo 1' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send for approval' })).toHaveProperty('disabled', true);
  readFails = false;
  await resume();
  expect(screen.getByLabelText('What happened')).toHaveProperty('value', 'Original note unsaved local detail');
  expect(patches).toHaveLength(0);
  expect(uploads).toBe(0);
});
it.each(['changed', 'submitted', 'different id'] as const)('keeps work and blocks writes when saved report is %s', async (change) => {
  const { qc } = await failed();
  report = {
    ...report,
    ...(change === 'changed'
      ? { note: 'Other tab note', updatedAt: '2026-12-13T02:00:00.000Z' }
      : change === 'submitted'
        ? { status: 'submitted' }
        : { id: newId() }),
  };
  await act(async () => qc.setQueryData(docKey('wastage', id), report));
  await check();
  await screen.findByText('Saved wastage changed');
  expect(screen.queryByRole('button', { name: 'Continue saved wastage' })).toBeNull();
  expect(screen.getByLabelText('What happened')).toHaveProperty('value', 'Original note local edits');
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
});
it('locks fields during a delayed save and ignores two submits in the same render turn', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  server.use(
    http.patch('/api/wastage/' + id, async () => {
      patches.push({});
      await gate;
      return HttpResponse.json(report);
    }),
  );
  mount();
  await selectPhotos();
  const form = screen.getByLabelText('What happened').closest('form')!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  await waitFor(() => expect(patches).toHaveLength(1));
  expect(screen.getByLabelText('What happened').closest('fieldset')).toHaveProperty('disabled', true);
  release();
  await screen.findByRole('button', { name: 'Check saved wastage' });
  expect(patches).toHaveLength(1);
});
it('keeps the created ID and does not create another draft after interrupted submit', async () => {
  const { onDone } = mount(false);
  await screen.findByRole('option', { name: /Fictional cement/ });
  await userEvent.selectOptions(screen.getByLabelText('Material'), itemId);
  await userEvent.type(screen.getByLabelText('Quantity lost'), '2');
  await userEvent.click(screen.getByRole('radio', { name: 'Handling / breakage' }));
  await userEvent.type(screen.getByLabelText('What happened'), 'Fictional new loss');
  await selectPhotos();
  mode = 'ok';
  server.use(
    http.post('/api/wastage/' + id + '/submit', () => {
      submits++;
      report = { ...report, status: 'submitted' };
      return new HttpResponse(null, { status: 503 });
    }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(submits).toBe(1));
  await check();
  await screen.findByText('Saved wastage changed');
  expect(creates).toBe(1);
  expect(onDone).not.toHaveBeenCalled();
  expect(screen.getByRole('img', { name: 'Photo 1' })).toBeTruthy();
});

it('pins the initial revision on PATCH and uses the acknowledged revision on submit', async () => {
  const headers: string[] = [];
  server.use(
    http.patch('/api/wastage/' + id, async ({ request }) => {
      headers.push(request.headers.get('if-match') ?? '');
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      report = { ...report, ...body, updatedAt: '2026-12-13T01:00:09.000Z' };
      return HttpResponse.json(report);
    }),
    http.post('/api/wastage/' + id + '/submit', ({ request }) => {
      headers.push(request.headers.get('if-match') ?? '');
      submits++;
      return HttpResponse.json({ ...report, status: 'submitted' });
    }),
  );
  const { onDone } = mount();
  await selectPhotos();
  mode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  expect(headers).toEqual([JSON.stringify(T0), '"2026-12-13T01:00:09.000Z"']);
});
it('preserves entered work and photo after conditional PATCH rejects a changed draft', async () => {
  server.use(
    http.patch('/api/wastage/' + id, () => {
      patches.push({});
      report = { ...report, note: 'Other tab revision', updatedAt: '2026-12-13T01:00:09.000Z' };
      return HttpResponse.json({ code: 'WASTAGE_CHANGED', message: 'The saved wastage changed.' }, { status: 409 });
    }),
  );
  mount();
  await selectPhotos();
  await userEvent.type(screen.getByLabelText('What happened'), ' keep local work');
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await screen.findByText('Saved wastage changed');
  await check();
  expect(screen.queryByRole('button', { name: 'Continue saved wastage' })).toBeNull();
  expect(screen.getByLabelText('What happened')).toHaveProperty('value', 'Original note keep local work');
  expect(screen.getByRole('img', { name: 'Photo 1' })).toBeTruthy();
  expect(patches).toHaveLength(1);
  expect(uploads).toBe(0);
});
it('removes a prior Continue confirmation if another read fails and never submits on reconnect', async () => {
  await failed();
  await check();
  await screen.findByRole('button', { name: 'Continue saved wastage' });
  readFails = true;
  await check();
  await screen.findByText('Could not check this wastage');
  expect(screen.queryByRole('button', { name: 'Continue saved wastage' })).toBeNull();
  act(() => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
  });
  expect(uploads).toBe(1);
  expect(submits).toBe(0);
});
it('does not reuse an uncertain creation without any returned record ID', async () => {
  server.use(
    http.post('/api/wastage', () => {
      creates++;
      return new HttpResponse(null, { status: 503 });
    }),
  );
  mount(false);
  await screen.findByRole('option', { name: /Fictional cement/ });
  await userEvent.selectOptions(screen.getByLabelText('Material'), itemId);
  await userEvent.type(screen.getByLabelText('Quantity lost'), '2');
  await userEvent.click(screen.getByRole('radio', { name: 'Handling / breakage' }));
  await userEvent.type(screen.getByLabelText('What happened'), 'Unconfirmed new log');
  await selectPhotos();
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await check();
  expect(screen.queryByRole('button', { name: 'Continue saved wastage' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open wastage logs' }).getAttribute('target')).toBe('_blank');
  expect(creates).toBe(1);
  expect(uploads).toBe(0);
});
