import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { todayIst } from '../../workflow';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import { docKey, type AssetDetail, type WriteoffDetail } from './types';

const server = setupServer();
const observer = user('owner'), writeId = newId(), assetId = newId();
const photo = new File(['fictional-photo'], 'fictional-writeoff.jpg', { type: 'image/jpeg' });
const evidence = { id: newId(), filename: photo.name, size: photo.size, mime: photo.type, at: '2026-12-13T04:00:00Z', uploadedBy: observer.id };
let asset: AssetDetail, writeoff: WriteoffDetail;
let creates: Record<string, unknown>[], transitions: number, uploads: number;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear(); setTokens({ accessToken: 'test', refreshToken: 'test' });
  creates = []; transitions = 0; uploads = 0;
  asset = {
    id: assetId, tag: 'FIC-MIX-01', name: 'Fictional mixer', category: 'machinery', itemId: null, makeModel: null, serialNo: null, qty: 2, originalQty: 2,
    capitalised: false, costInBooks: false, source: 'direct', acquiredOn: '2026-10-01', purchaseRef: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
    transferId: newId(), custodianType: 'user', custodianUserId: observer.id, custodianContractorId: null, custodianName: observer.name, condition: 'active', lastVerifiedOn: null,
    verificationDueOn: null, verificationDue: false, notes: null, createdBy: observer.id, createdAt: '2026-12-13T04:00:00Z', events: [], verifications: [], writeoffs: [],
  };
  writeoff = {
    id: writeId, docNo: null, assetId, assetTag: asset.tag, assetName: asset.name, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
    writeoffDate: todayIst(), qty: 1, reason: 'damaged_beyond_repair', status: 'draft', createdBy: observer.id, createdByName: observer.name, createdByRole: 'owner', createdAt: '2026-12-13T04:00:00Z',
    assetQty: 2, stale: false, capitalised: false, costInBooks: false, note: 'Fictional damaged mixer at original site', contractorId: null, contractorName: null,
    journalEntryId: null, attachments: [evidence], history: [],
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(observer)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: params.key === 'approval.owner_self_approve' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/site/contractors', () => HttpResponse.json([])),
    http.get('/api/assets/' + assetId, () => HttpResponse.json(asset)),
    http.get('/api/asset-writeoffs/' + writeId, () => HttpResponse.json(writeoff)),
    http.get('/api/files/' + evidence.id, () => new HttpResponse('fictional-photo', { headers: { 'content-type': photo.type } })),
    http.post('/api/files', () => { uploads++; return HttpResponse.json(evidence, { status: 201 }); }),
    http.post('/api/asset-writeoffs', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return HttpResponse.json(writeoff, { status: 201 }); }),
    http.post('/api/asset-writeoffs/' + writeId + '/submit', () => { transitions++; writeoff = { ...writeoff, status: 'submitted' }; return HttpResponse.json(writeoff); }),
  );
});
function show(path: string) {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return qc;
}
async function openDialog() {
  const main = await screen.findByRole('main');
  await within(main).findByRole('heading', { name: /Fictional mixer/ });
  await userEvent.click(within(main).getByRole('button', { name: 'More' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Write off' }));
  await userEvent.type(screen.getByLabelText('What happened'), 'Fictional observation at original site');
  await userEvent.upload(within(screen.getByRole('dialog')).getByLabelText(/Take a photo/), photo);
}
function retained() {
  const d = screen.getByRole('dialog');
  expect(within(d).getByLabelText('What happened')).toHaveProperty('value', 'Fictional observation at original site');
  expect(within(d).getByRole('img', { name: 'Photo 1' })).toBeTruthy();
}

it('shows stale origin-site evidence without edit, upload or submit and never displays a null current quantity', async () => {
  writeoff = { ...writeoff, stale: true, assetQty: null };
  show('/assets/write-offs/' + writeId);
  await screen.findByText('Write-off belongs to an earlier site assignment');
  expect(screen.getByText(writeoff.note)).toBeTruthy();
  expect(await screen.findByRole('img', { name: evidence.filename })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send for approval' })).toBeNull();
  expect(screen.queryByLabelText('Add a photo or PDF')).toBeNull();
  expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
  expect(screen.queryByText(/of null/)).toBeNull();
  expect(screen.getByText('1 piece')).toBeTruthy();
});

it('retains rejection on a stale submitted write-off while hiding approval', async () => {
  writeoff = { ...writeoff, status: 'submitted', createdBy: newId(), createdByRole: 'supervisor', stale: true };
  show('/assets/write-offs/' + writeId);
  await screen.findByText('Write-off belongs to an earlier site assignment');
  expect(screen.queryByRole('button', { name: 'Approve write-off' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy();
});

it('preserves posted cancellation even when an assignment flag is present', async () => {
  writeoff = { ...writeoff, status: 'posted', stale: true, docNo: 'AWO/26-27/00011' };
  show('/assets/write-offs/' + writeId);
  expect(await screen.findByRole('button', { name: 'Cancel and reverse' })).toBeTruthy();
  expect(screen.queryByText('Write-off belongs to an earlier site assignment')).toBeNull();
});

it('removes a still-open approval confirmation when a read makes the assignment stale', async () => {
  writeoff = { ...writeoff, status: 'submitted', createdBy: newId(), createdByRole: 'supervisor' };
  const qc = show('/assets/write-offs/' + writeId);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve write-off' }));
  await screen.findByRole('dialog');
  writeoff = { ...writeoff, stale: true };
  await act(async () => { await qc.refetchQueries({ queryKey: docKey('asset_writeoff', writeId) }); });
  await screen.findByText('Write-off belongs to an earlier site assignment');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Approve write-off' })).toBeNull();
  expect(transitions).toBe(0);
});

it('refreshes a stale approval refusal and removes approval and its confirmation without retry', async () => {
  writeoff = { ...writeoff, status: 'submitted', createdBy: newId(), createdByRole: 'supervisor' };
  server.use(http.post('/api/asset-writeoffs/' + writeId + '/approve', () => {
    transitions++; writeoff = { ...writeoff, stale: true };
    return HttpResponse.json({ code: 'ASSET_WRITEOFF_STALE', message: 'Write-off belongs to an earlier assignment.' }, { status: 409 });
  }));
  show('/assets/write-offs/' + writeId);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve write-off' }));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Approve' }));
  await screen.findByText('Write-off belongs to an earlier site assignment');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Approve write-off' })).toBeNull();
  expect(transitions).toBe(1);
});

it.each([true, false])('pins original project and optional transfer token when creating a write-off (modern=%s)', async modern => {
  if (!modern) delete asset.transferId;
  const token = asset.transferId;
  show('/assets/' + assetId); await openDialog();
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await waitFor(() => expect(transitions).toBe(1));
  expect(creates[0]).toMatchObject({ assetId, expectedProjectId: PROJECT.id, note: 'Fictional observation at original site' });
  if (modern) expect(creates[0]?.expectedTransferId).toBe(token);
  else expect(creates[0]).not.toHaveProperty('expectedTransferId');
});

it.each(['another site', 'away and back'])('retains entries and stops submission after transfer to %s while dialog is open', async scenario => {
  const qc = show('/assets/' + assetId); await openDialog();
  asset = { ...asset, transferId: newId(), ...(scenario === 'another site' ? { projectId: newId(), projectCode: 'FIC-NEW' } : {}) };
  await act(async () => { await qc.refetchQueries({ queryKey: docKey('asset', assetId) }); });
  await screen.findByText('Write-off belongs to an earlier site assignment');
  retained();
  expect(screen.getByRole('button', { name: 'Send for approval' })).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(0); expect(uploads).toBe(0);
});

it.each(['upload', 'submit'])('preserves the known saved draft link after %s failure and never creates it again', async stage => {
  if (stage === 'upload') server.use(http.post('/api/files', () => { uploads++; return new HttpResponse(null, { status: 503 }); }));
  else server.use(http.post('/api/asset-writeoffs/' + writeId + '/submit', () => { transitions++; return new HttpResponse(null, { status: 503 }); }));
  show('/assets/' + assetId); await openDialog();
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  expect(await within(screen.getByRole('dialog')).findByRole('link', { name: 'Open saved write-off' })).toHaveProperty('href', expect.stringContaining('/assets/write-offs/' + writeId));
  retained();
  expect(screen.getByRole('button', { name: 'Send for approval' })).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(1);
});


it('approves with an empty optional comment and sends an empty body', async () => {
  writeoff = { ...writeoff, status: 'submitted', createdBy: newId(), createdByRole: 'supervisor' };
  let body: unknown;
  server.use(http.post('/api/asset-writeoffs/' + writeId + '/approve', async ({ request }) => {
    body = await request.json(); transitions++; writeoff = { ...writeoff, status: 'posted' }; return HttpResponse.json(writeoff);
  }));
  show('/assets/write-offs/' + writeId);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve write-off' }));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(transitions).toBe(1));
  expect(body).toEqual({});
  expect(screen.queryByText('Enter a reason')).toBeNull();
});

it('keeps an edited note visible and blocks saving again after a stale patch refusal', async () => {
  let patches = 0;
  server.use(http.patch('/api/asset-writeoffs/' + writeId, () => {
    patches++; writeoff = { ...writeoff, stale: true };
    return HttpResponse.json({ code: 'ASSET_WRITEOFF_STALE', message: 'Assignment changed.' }, { status: 409 });
  }));
  show('/assets/write-offs/' + writeId);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const d = await screen.findByRole('dialog');
  await userEvent.clear(within(d).getByLabelText('What happened'));
  await userEvent.type(within(d).getByLabelText('What happened'), 'Updated fictional negotiation note');
  await userEvent.click(within(d).getByRole('button', { name: 'Save' }));
  await within(d).findByText('Write-off belongs to an earlier site assignment');
  expect(within(d).getByLabelText('What happened')).toHaveProperty('value', 'Updated fictional negotiation note');
  expect(within(d).getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
  expect(patches).toBe(1);
});

it('refreshes the asset after a stale creation refusal and retains local photo and note without blind retry', async () => {
  server.use(http.post('/api/asset-writeoffs', async ({ request }) => {
    creates.push(await request.json() as Record<string, unknown>);
    asset = { ...asset, transferId: newId() };
    return HttpResponse.json({ code: 'ASSET_WRITEOFF_STALE', message: 'Assignment changed.' }, { status: 409 });
  }));
  show('/assets/' + assetId); await openDialog();
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await screen.findByText('Write-off belongs to an earlier site assignment');
  retained();
  expect(screen.getByRole('button', { name: 'Send for approval' })).toHaveProperty('disabled', true);
  expect(creates).toHaveLength(1); expect(uploads).toBe(0); expect(transitions).toBe(0);
});

it.each(['not saved', 'already saved', 'different photo', 'changed quantity', 'transferred'] as const)(
  'only resumes the original draft after a failed photo response (%s)', async outcome => {
    let reads = 0;
    server.use(
      http.post('/api/files', () => {
        uploads++;
        if (uploads === 1) return new HttpResponse(null, { status: 503 });
        return HttpResponse.json(evidence, { status: 201 });
      }),
      http.get('/api/asset-writeoffs/' + writeId, () => {
        reads++;
        return HttpResponse.json({
          ...writeoff, ...creates[0], qty: outcome === 'changed quantity' ? 1 : 2, stale: outcome === 'transferred',
          attachments: outcome === 'not saved' ? [] : [{ ...evidence, filename: outcome === 'different photo' ? 'different.jpg' : photo.name }],
        });
      }),
    );
    show('/assets/' + assetId); await openDialog();
    await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(await dialog.findByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(reads).toBe(1));
    expect(uploads).toBe(1);
    expect(transitions).toBe(0);
    retained();
    if (outcome === 'already saved' || outcome === 'not saved') {
      await userEvent.click(await dialog.findByRole('button', { name: 'Finish saved write-off' }));
      await waitFor(() => expect(transitions).toBe(1));
      expect(uploads).toBe(outcome === 'already saved' ? 1 : 2);
    } else {
      await dialog.findByText(outcome === 'transferred' ? 'Write-off belongs to an earlier site assignment' : 'Could not match the saved write-off. Review it before continuing.');
      expect(dialog.queryByRole('button', { name: 'Finish saved write-off' })).toBeNull();
      expect(transitions).toBe(0);
    }
    expect(creates).toHaveLength(1);
  },
);

it('requires a fresh assignment after the previous supervisor loses access before creation', async () => {
  server.use(http.post('/api/asset-writeoffs', () => HttpResponse.json({ code: 'PROJECT_FORBIDDEN', message: 'No site access' }, { status: 403 })));
  show('/assets/' + assetId);
  await openDialog();
  await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
  await screen.findByText('Write-off belongs to an earlier site assignment');
  retained();
  expect(screen.getByRole('button', { name: 'Send for approval' })).toHaveProperty('disabled', true);
  expect(uploads).toBe(0);
});

it('stops a pending submission after the site supervisor loses destination access', async () => {
  server.use(http.post('/api/asset-writeoffs/' + writeId + '/submit', () => {
    transitions++;
    return HttpResponse.json({ code: 'PROJECT_FORBIDDEN', message: 'No site access' }, { status: 403 });
  }));
  show('/assets/write-offs/' + writeId);
  await userEvent.click(await screen.findByRole('button', { name: 'Send for approval' }));
  await screen.findByText('Write-off belongs to an earlier site assignment');
  expect(screen.queryByRole('button', { name: 'Send for approval' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
  expect(transitions).toBe(1);
});

it('keeps the note while correcting an empty or future date on an editable report', async () => {
  writeoff.writeoffDate = '2099-01-01';
  show('/assets/write-offs/' + writeId);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const edit = within(await screen.findByRole('dialog'));
  const date = edit.getByLabelText('Date');
  const save = edit.getByRole('button', { name: 'Save' });
  expect(save).toHaveProperty('disabled', true);
  fireEvent.change(date, { target: { value: '' } });
  expect(save).toHaveProperty('disabled', true);
  fireEvent.change(date, { target: { value: todayIst() } });
  expect(save).toHaveProperty('disabled', false);
  expect(edit.getByLabelText('What happened')).toHaveProperty('value', writeoff.note);
});
