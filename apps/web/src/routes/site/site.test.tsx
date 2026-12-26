import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { todayIst } from '../../workflow';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, renderWithQuery, testQueryClient } from '../../test-utils';
import { makeRouter } from '../../router';
import { AssetForm } from './AssetForm';
import { WastageForm } from './WastageForm';
import type { AssetDetail, AssetVerification, AuditDetail } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const CEMENT = { projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId: newId(), itemCode: 'CEM-OPC53', itemName: 'Cement OPC 53', category: 'material', uom: 'bag', reorderLevel: null, qty: '120.000', receivedQty: '200.000', issuedQty: '80.000', lastMovement: '2026-12-10' };
const photo = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'torn-bags.jpg', { type: 'image/jpeg' });
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  globalThis.URL.createObjectURL ??= () => 'blob:preview';
  globalThis.URL.revokeObjectURL ??= () => undefined;
  server.use(
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/stock/balances', () => HttpResponse.json([CEMENT])),
    http.get('/api/site/contractors', () => HttpResponse.json([{ id: newId(), name: 'Ram Civil Works', trade: 'civil' }])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
  );
});

describe('Wastage log', () => {
  it('needs a photo to go for approval, then saves, uploads the photo and submits', async () => {
    const id = newId();
    const calls: string[] = [];
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/wastage', async ({ request }) => {
        calls.push('create');
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id, status: 'draft' }, { status: 201 });
      }),
      http.post('/api/files', () => {
        calls.push('upload');
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
      http.post(`/api/wastage/${id}/submit`, () => {
        calls.push('submit');
        return HttpResponse.json({ id, status: 'submitted' });
      }),
    );
    const onDone = vi.fn();
    renderWithQuery(<WastageForm onDone={onDone} />);
    // The only site is chosen for the user.
    await screen.findByRole('option', { name: /Cement OPC 53/ });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Material' }), CEMENT.itemId);
    await userEvent.type(screen.getByRole('textbox', { name: 'Quantity lost' }), '6');
    await userEvent.click(screen.getByRole('radio', { name: 'Handling / breakage' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'What happened' }), 'Bags torn while unloading in rain');

    await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(screen.getByText('Add at least one photo.')).toBeTruthy();
    expect(calls).toEqual([]);

    await userEvent.upload(fileInput(), photo());
    await userEvent.click(screen.getByRole('button', { name: 'Send for approval' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls).toEqual(['create', 'upload', 'submit']);
    expect(body).toMatchObject({ projectId: PROJECT.id, itemId: CEMENT.itemId, qty: '6', reason: 'handling', contractorId: null });
  });

  it('will not log more than the site holds', async () => {
    renderWithQuery(<WastageForm onDone={vi.fn()} />);
    await screen.findByRole('option', { name: /Cement OPC 53/ });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Material' }), CEMENT.itemId);
    await userEvent.type(screen.getByRole('textbox', { name: 'Quantity lost' }), '150');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByText('Only 120 bag on hand')).toBeTruthy();
  });
});

function audit(over: Partial<AuditDetail> = {}): AuditDetail {
  return {
    id: newId(), docNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, auditDate: '2026-12-12', note: null, tolerancePct: 2, flaggedCount: 0,
    status: 'draft', journalEntryId: null, counted: 0, attachments: [], history: [], createdAt: NOW, createdBy: 'me',
    lines: [
      { itemId: CEMENT.itemId, itemCode: 'CEM-OPC53', itemName: 'Cement OPC 53', category: 'material', uom: 'bag', bookQty: '100.000', countedQty: null, remark: null, flagged: false, varianceQty: null, variancePct: null },
      { itemId: newId(), itemCode: 'STL-TMT12', itemName: 'TMT bar 12 mm', category: 'material', uom: 'kg', bookQty: '1000.000', countedQty: null, remark: null, flagged: false, varianceQty: null, variancePct: null },
    ],
    ...over,
  };
}

describe('Stock count sheet', () => {
  it('flags a count beyond tolerance as it is typed and sends every count on submit', async () => {
    const supervisor = { ...user('supervisor', 'me'), projectIds: [PROJECT.id] };
    const a = audit();
    let patched: { lines: Array<{ itemId: string; countedQty: string | null; remark: string | null }> } | undefined;
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get('/api/items', () => HttpResponse.json([])),
      http.get(`/api/stock-audits/${a.id}`, () => HttpResponse.json(a)),
      http.patch(`/api/stock-audits/${a.id}`, async ({ request }) => {
        patched = (await request.json()) as typeof patched;
        return HttpResponse.json(a);
      }),
      http.post(`/api/stock-audits/${a.id}/submit`, () => HttpResponse.json({ ...a, status: 'submitted', docNo: 'SA/26-27/0001' })),
    );
    renderApp(`/stock-control/audits/${a.id}`);
    const cement = await screen.findByRole('textbox', { name: 'Cement OPC 53 counted' });
    await userEvent.type(cement, '95');
    expect(screen.getByText('−5 bag')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Cement OPC 53 remark' })).toBeTruthy();
    expect(screen.getByText('· 1 beyond tolerance')).toBeTruthy();

    expect((screen.getByRole('button', { name: 'Submit count' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Fill the rest as book' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Cement OPC 53 remark' }), '5 bags set hard');
    await userEvent.click(screen.getByRole('button', { name: 'Submit count' }));
    await waitFor(() => expect(patched).toBeDefined());
    expect(patched!.lines).toEqual([
      { itemId: CEMENT.itemId, countedQty: '95', remark: '5 bags set hard' },
      { itemId: a.lines[1]!.itemId, countedQty: '1000', remark: null },
    ]);
  });

  it('offers only a recount when the book moved after the count was submitted', async () => {
    const base = audit();
    const a = audit({
      status: 'submitted',
      docNo: 'SAU/26-27/00002',
      counted: 2,
      createdBy: 'someone-else',
      createdByRole: 'supervisor',
      bookChangedCount: 1,
      lines: [
        { ...base.lines[0]!, countedQty: '95.000', varianceQty: '-5.000', variancePct: -5, flagged: true, bookNowQty: '130.000' },
        { ...base.lines[1]!, countedQty: '1000.000', varianceQty: '0.000', variancePct: 0 },
      ],
    });
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('manager', 'mgr'))),
      http.get(`/api/stock-audits/${a.id}`, () => HttpResponse.json(a)),
    );
    renderApp(`/stock-control/audits/${a.id}`);
    expect(await screen.findByText('The book moved for 1 item after this count was submitted')).toBeTruthy();
    expect(screen.getByText('now 130 bag')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Send back for recount' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve and adjust stock' })).toBeNull();
  });
});

function asset(over: Partial<AssetDetail> = {}): AssetDetail {
  return {
    id: newId(), tag: 'AB-MIX-01', name: 'Concrete mixer 10/7', category: 'machinery', itemId: null, makeModel: 'Kirloskar', serialNo: 'KM-7781', qty: 1, originalQty: 1,
    capitalised: true, costInBooks: true, source: 'direct', acquiredOn: '2026-10-01', purchaseRef: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
    custodianType: 'contractor', custodianUserId: null, custodianContractorId: newId(), custodianName: 'Ram Civil Works', condition: 'active', lastVerifiedOn: '2026-11-01',
    verificationDueOn: '2026-12-01', verificationDue: true, notes: null, createdBy: newId(), createdAt: NOW,
    events: [{ id: newId(), event: 'register', date: '2026-10-01', fromProjectCode: null, toProjectCode: PROJECT.code, fromCustodian: null, toCustodian: 'Ram Civil Works', fromCondition: null, toCondition: 'active', qty: 1, note: null, byName: 'owner user', createdAt: NOW }],
    verifications: [], writeoffs: [],
    ...over,
  };
}

describe('Site asset', () => {
  it('shows a due check-in, hides cost from a supervisor, and needs a photo to record one', async () => {
    const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
    const a = asset();
    const created = vi.fn();
    server.use(
      http.get('/api/me', () => HttpResponse.json(supervisor)),
      http.get(`/api/assets/${a.id}`, () => HttpResponse.json(a)),
      http.post(`/api/assets/${a.id}/verifications`, () => {
        created();
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
    );
    renderApp(`/assets/${a.id}`);
    expect(await screen.findByText('Check-in due since 1 Dec 2026')).toBeTruthy();
    expect(screen.queryByText('Book cost')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Check in' }));
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    expect(screen.getByText('Add at least one photo.')).toBeTruthy();
    expect(created).not.toHaveBeenCalled();
  });

  it('shows the office the book cost and where it is capitalised', async () => {
    const a = asset({ costPaise: 85_000_00 });
    server.use(http.get('/api/me', () => HttpResponse.json(user('accountant'))), http.get(`/api/assets/${a.id}`, () => HttpResponse.json(a)));
    renderApp(`/assets/${a.id}`);
    expect(await screen.findByText('₹85,000.00')).toBeTruthy();
    expect(screen.getByText('Capitalised (1210 Plant & Machinery)')).toBeTruthy();
    // An accountant manages the register but does not check assets in at site.
    expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull();
  });

  it('says when a capitalised asset was expensed in the books, so a write-off posts nothing', async () => {
    const a = asset({ costPaise: 40_000_00, costInBooks: false, name: 'Needle vibrator' });
    server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))), http.get(`/api/assets/${a.id}`, () => HttpResponse.json(a)));
    renderApp(`/assets/${a.id}`);
    expect(await screen.findByText('Capitalised in the register; cost expensed in the books')).toBeTruthy();
    expect(screen.queryByText('Capitalised (1210 Plant & Machinery)')).toBeNull();
  });
});

describe('Contractor recoveries', () => {
  it('settles a recovery outside an RA bill only against a posted voucher number', async () => {
    const rec = {
      id: newId(), contractorId: newId(), contractorName: 'Ram Civil Works', projectId: PROJECT.id, projectCode: PROJECT.code, sourceType: 'wastage' as const,
      sourceId: newId(), sourceNo: 'WS/26-27/00001', description: 'Cement bags burst', amountPaise: 2000_00, status: 'open' as const, raBillRef: null, recoveredOn: null,
      waiveReason: null, settledByName: null, settledAt: null, createdAt: NOW,
    };
    let sent: unknown = null;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.get('/api/wastage/recoveries', () => HttpResponse.json([rec])),
      http.post(`/api/wastage/recoveries/${rec.id}/recover`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ ...rec, status: 'recovered' });
      }),
    );
    renderApp('/stock-control/recoveries');
    await userEvent.click((await screen.findAllByRole('button', { name: 'Mark recovered' }))[0]!);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText(/RA bill number/)).toBeNull();
    await userEvent.type(within(dialog).getByLabelText(/Receipt or journal voucher no\./), 'rv/26-27/00012');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark recovered' }));
    await waitFor(() => expect(sent).toEqual({ voucherNo: 'RV/26-27/00012' }));
  });
});


describe('Asset check-in site assignment recovery', () => {
  const attachment = { id: newId(), filename: 'fictional-asset.jpg', mime: 'image/jpeg', size: 4, uploadedBy: newId(), at: NOW };
  const observer = user('owner');
  let current: AssetDetail;
  let creates: Record<string, unknown>[], uploads: number, records: number, discards: number, failRead: boolean, readStatus: number, reads: number;
  const verification = (over: Partial<AssetVerification> = {}): AssetVerification => ({
    id: newId(), projectId: PROJECT.id, stale: false, foundQty: 1, condition: 'active', note: 'Seen at original fictional site', lat: null, lng: null,
    status: 'draft', createdBy: observer.id, byName: observer.name, createdAt: NOW, recordedAt: null, attachments: [attachment], ...over,
  });
  beforeEach(() => {
    current = asset({ transferId: newId() });
    creates = []; uploads = 0; records = 0; discards = 0; failRead = false; readStatus = 503; reads = 0;
    server.use(
      http.get('/api/me', () => HttpResponse.json(observer)),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/assets/:id', () => { reads++; return failRead ? new HttpResponse(null, { status: readStatus }) : HttpResponse.json(current); }),
      http.get('/api/files/' + attachment.id, () => new HttpResponse(new Uint8Array([0xff, 0xd8]), { headers: { 'content-type': 'image/jpeg' } })),
      http.post('/api/assets/:id/verifications', async ({ request }) => {
        const body = await request.json() as Record<string, unknown>; creates.push(body);
        const v = verification({ foundQty: Number(body.foundQty), condition: body.condition as AssetVerification['condition'], note: body.note as string | null, attachments: [] });
        current = { ...current, verifications: [...current.verifications, v] };
        return HttpResponse.json({ id: v.id }, { status: 201 });
      }),
      http.post('/api/files', () => {
        uploads++; const sent = { ...attachment, filename: photo().name, size: photo().size };
        current = { ...current, verifications: current.verifications.map(v => v.status === 'draft' ? { ...v, attachments: [...v.attachments, sent] } : v) };
        return HttpResponse.json(sent, { status: 201 });
      }),
      http.post('/api/asset-verifications/:id/record', ({ params }) => {
        records++;
        current = { ...current, verifications: current.verifications.map(v => v.id === params.id ? { ...v, status: 'posted', recordedAt: NOW } : v) };
        return HttpResponse.json({ id: params.id, status: 'posted' });
      }),
      http.post('/api/asset-verifications/:id/discard', ({ params }) => {
        discards++;
        current = { ...current, verifications: current.verifications.filter(v => v.id !== params.id) };
        return HttpResponse.json({ id: params.id });
      }),
    );
  });
  function show() {
    const qc = testQueryClient();
    const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/assets/' + current.id] }));
    render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
    return qc;
  }
  async function dialog() {
    await userEvent.click(await screen.findByRole('button', { name: 'Check in' }));
    await userEvent.type(screen.getByLabelText('Note (optional)'), 'Fictional original site observation');
    await userEvent.upload(within(screen.getByRole('dialog')).getByLabelText(/Take a photo|Add photos|Photo/i), photo());
  }
  function dialogRetained() {
    const d = screen.getByRole('dialog');
    expect(within(d).getByLabelText('Note (optional)')).toHaveProperty('value', 'Fictional original site observation');
    expect(within(d).getByRole('img', { name: /Photo 1/ })).toBeTruthy();
  }

  it.each([true, false])('pins the original assignment on create while supporting legacy token presence %s', async modern => {
    if (!modern) delete current.transferId;
    const token = current.transferId;
    show(); await dialog();
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    await waitFor(() => expect(records).toBe(1));
    expect(creates[0]).toMatchObject({ expectedProjectId: PROJECT.id, note: 'Fictional original site observation' });
    if (modern) expect(creates[0]?.expectedTransferId).toBe(token);
    else expect(creates[0]).not.toHaveProperty('expectedTransferId');
  });

  it('preserves an open observation when the asset moves and makes no create or upload from the old assignment', async () => {
    const qc = show(); await dialog();
    current = { ...current, projectId: newId(), projectCode: 'FIC-NEW', projectName: 'Fictional new site', transferId: newId() };
    await act(async () => { await qc.refetchQueries({ queryKey: ['doc', 'asset', current.id] }); });
    await screen.findByText('Check-in belongs to an earlier site assignment');
    dialogRetained();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Record check-in' })).toHaveProperty('disabled', true);
    expect(creates).toHaveLength(0); expect(uploads).toBe(0); expect(records).toBe(0);
  });

  it('keeps stale draft note and photos readable with discard, and allows a fresh independent check-in', async () => {
    current = { ...current, projectId: newId(), projectCode: 'FIC-NEW', transferId: newId(), verifications: [verification({ stale: true })] };
    show();
    await screen.findByText('Check-in belongs to an earlier site assignment');
    expect(screen.getByText('Seen at original fictional site')).toBeTruthy();
    expect(await screen.findByRole('img', { name: attachment.filename })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record check-in' })).toBeNull();
    expect(screen.queryByLabelText('Add a photo or PDF')).toBeNull();
    expect(screen.getByRole('button', { name: 'Check in' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    await waitFor(() => expect(discards).toBe(1));
    expect(records).toBe(0); expect(uploads).toBe(0);
  });

  it.each(['ASSET_CHECK_IN_STALE', 'PROJECT_FORBIDDEN'])('stops a pending draft after %s and retains the observation without blind retry', async code => {
    const v = verification(); current.verifications = [v];
    server.use(http.post('/api/asset-verifications/:id/record', () => {
      records++;
      return HttpResponse.json({ code, message: 'Asset site assignment changed.' }, { status: code === 'PROJECT_FORBIDDEN' ? 403 : 409 });
    }));
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in belongs to an earlier site assignment');
    expect(screen.getByText(v.note!)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record check-in' })).toBeNull();
    expect(screen.queryByLabelText('Add a photo or PDF')).toBeNull();
    expect(records).toBe(1); expect(uploads).toBe(0);
  });

  it('preserves dialog entries after draft creation and upload failure and checks that exact draft without creating again', async () => {
    server.use(http.post('/api/files', () => { uploads++; return new HttpResponse(null, { status: 503 }); }));
    show(); await dialog();
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in status not confirmed');
    dialogRetained();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Record check-in' })).toHaveProperty('disabled', true);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Check status' }));
    await screen.findByText('Draft confirmed. Your note and photos are kept. Finish this saved check-in when ready.');
    expect(creates).toHaveLength(1); expect(uploads).toBe(1); expect(records).toBe(0);
  });

  it('requires a safe read after an ambiguous record and recognizes the exact posted check-in without duplicate writes', async () => {
    server.use(http.post('/api/asset-verifications/:id/record', ({ params }) => {
      records++;
      current = { ...current, verifications: current.verifications.map(v => v.id === params.id ? { ...v, status: 'posted', recordedAt: NOW } : v) };
      return new HttpResponse(null, { status: 503 });
    }));
    show(); await dialog();
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in status not confirmed');
    dialogRetained();
    failRead = true;
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Check status' }));
    await screen.findByText('Could not confirm this check-in. Check again before continuing.');
    dialogRetained();
    failRead = false;
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(creates).toHaveLength(1); expect(uploads).toBe(1); expect(records).toBe(1);
  });

  it('does not blindly repeat creation when the create response was lost', async () => {
    server.use(http.post('/api/assets/:id/verifications', async ({ request }) => { creates.push(await request.json() as Record<string, unknown>); return new HttpResponse(null, { status: 503 }); }));
    show(); await dialog();
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in status not confirmed');
    dialogRetained();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Record check-in' })).toHaveProperty('disabled', true);
    expect(creates).toHaveLength(1); expect(uploads).toBe(0); expect(records).toBe(0);
  });

  it('retains an open observation after a background read failure', async () => {
    const qc = show(); await dialog();
    failRead = true;
    await act(async () => { await qc.refetchQueries({ queryKey: ['doc', 'asset', current.id] }); });
    dialogRetained(); expect(creates).toHaveLength(0);
  });

  it('blocks an observation after moving away and back to the same site', async () => {
    const qc = show(); await dialog();
    current = { ...current, transferId: newId() };
    await act(async () => { await qc.refetchQueries({ queryKey: ['doc', 'asset', current.id] }); });
    await screen.findByText('Check-in belongs to an earlier site assignment');
    dialogRetained();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Record check-in' })).toHaveProperty('disabled', true);
    expect(creates).toHaveLength(0);
  });

  it.each([401, 403, 404])('hides cached asset and actions after a definitive background %s response', async status => {
    const qc = show(); await dialog();
    // 401 is returned after the refresh route also definitively rejects the session.
    server.use(http.post('/api/auth/refresh', () => HttpResponse.json({ code: 'NO_SESSION' }, { status: 401 })));
    failRead = true; readStatus = status;
    await act(async () => { await qc.refetchQueries({ queryKey: ['doc', 'asset', current.id] }); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull();
    expect(screen.queryByText('Concrete mixer 10/7')).toBeNull();
    expect(creates).toHaveLength(0);
  });

  it('reads again on close after an uncertain creation so a saved draft can be reviewed', async () => {
    server.use(http.post('/api/assets/:id/verifications', async ({ request }) => {
      creates.push(await request.json() as Record<string, unknown>);
      current = { ...current, verifications: [verification({ note: 'Fictional original site observation', attachments: [] })] };
      return new HttpResponse(null, { status: 503 });
    }));
    show(); await dialog();
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in status not confirmed');
    const before = reads;
    await userEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await screen.findByText('Your check-in is not recorded yet');
    expect(reads).toBeGreaterThan(before);
    expect(creates).toHaveLength(1); expect(uploads).toBe(0); expect(records).toBe(0);
  });

  it('checks a pending ambiguous record by GET and recognizes a matching posted observation without repeating recording', async () => {
    const v = verification(); current.verifications = [v];
    server.use(http.post('/api/asset-verifications/:id/record', () => {
      records++;
      current = { ...current, verifications: [{ ...v, status: 'posted', recordedAt: NOW }] };
      return new HttpResponse(null, { status: 503 });
    }));
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in status not confirmed');
    expect(screen.queryByRole('button', { name: 'Record check-in' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(screen.queryByText('Check-in status not confirmed')).toBeNull());
    expect(screen.getByText(v.note!)).toBeTruthy();
    expect(records).toBe(1); expect(creates).toHaveLength(0); expect(uploads).toBe(0);
  });


  it.each(['failed', 'committed response lost'] as const)('finishes the same confirmed draft after an upload %s without losing or duplicating its photo', async failure => {
    server.use(http.post('/api/files', () => {
      uploads++;
      const sent = { ...attachment, filename: photo().name, size: photo().size };
      if (uploads > 1 || failure === 'committed response lost') current = { ...current, verifications: current.verifications.map(v => ({ ...v, attachments: [...v.attachments, sent] })) };
      return uploads === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(sent, { status: 201 });
    }));
    show(); await dialog();
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in status not confirmed');
    dialogRetained();
    expect(screen.queryByRole('button', { name: 'Finish saved check-in' })).toBeNull();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Check status' }));
    await screen.findByText('Check-in saved as draft');
    dialogRetained();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Finish saved check-in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(creates).toHaveLength(1);
    expect(uploads).toBe(failure === 'failed' ? 2 : 1);
    expect(records).toBe(1);
    expect(current.verifications[0]?.attachments).toHaveLength(1);
  });

  it.each(['wrong photo', 'moved'] as const)('retains the local photo and blocks finishing when a confirmed draft has %s', async mismatch => {
    server.use(http.post('/api/files', () => { uploads++; return new HttpResponse(null, { status: 503 }); }));
    show(); await dialog();
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in status not confirmed');
    if (mismatch === 'moved') current = { ...current, projectId: newId(), transferId: newId(), verifications: current.verifications.map(v => ({ ...v, stale: true })) };
    else current = { ...current, verifications: current.verifications.map(v => ({ ...v, attachments: [{ ...attachment, filename: 'someone-elses-photo.jpg' }] })) };
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Check status' }));
    if (mismatch === 'moved') await within(screen.getByRole('dialog')).findByText('Check-in belongs to an earlier site assignment');
    else await screen.findByText('Could not confirm this check-in. Check again before continuing.');
    dialogRetained();
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Finish saved check-in' })).toBeNull();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Record check-in' })).toHaveProperty('disabled', true);
    expect(creates).toHaveLength(1); expect(uploads).toBe(1); expect(records).toBe(0);
  });


  it('hides cached asset actions when an explicit saved-check lookup definitively denies access', async () => {
    server.use(http.post('/api/files', () => { uploads++; return new HttpResponse(null, { status: 503 }); }));
    show(); await dialog();
    await userEvent.click(screen.getByRole('button', { name: 'Record check-in' }));
    await screen.findByText('Check-in status not confirmed');
    failRead = true; readStatus = 403;
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull();
    expect(screen.queryByText('Concrete mixer 10/7')).toBeNull();
    expect(creates).toHaveLength(1); expect(records).toBe(0);
  });

});

describe('Equipment dates', () => {
  it.each([
    ['Move to another site', '2020-04-21'], ['Change holder', '2020-04-18'],
    ['Report condition', '2020-04-21'], ['Write off', '2020-04-15'],
  ])('shows the date limit for %s using the latest relevant history', async (action, min) => {
    const a = asset({ acquiredOn: '2020-04-01' });
    const base = a.events[0]!;
    a.events = [
      { ...base, id: newId(), event: 'custody', date: '2020-04-18' },
      { ...base, id: newId(), event: 'verify', date: '2020-04-21' },
      { ...base, id: newId(), event: 'transfer', date: '2020-04-15' },
    ];
    server.use(http.get('/api/me', () => HttpResponse.json(user('owner'))), http.get('/api/site/people', () => HttpResponse.json([])),
      http.get('/api/assets/' + a.id, () => HttpResponse.json(a)));
    renderApp('/assets/' + a.id);
    const main = within(await screen.findByRole('main'));
    await main.findByRole('heading', { name: /Concrete mixer/ });
    await userEvent.click(main.getByRole('button', { name: 'More' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: action }));
    const dialog = within(screen.getByRole('dialog'));
    const date = dialog.getByLabelText('Date');
    expect(date.getAttribute('min')).toBe(min);
    fireEvent.change(date, { target: { value: '2020-04-05' } });
    expect(date.getAttribute('aria-invalid')).toBe('true');
    expect(dialog.getByText(/Choose.*Apr 2020 or later/)).toBeTruthy();
    fireEvent.change(date, { target: { value: min } });
    expect(date.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('rejects a future purchase and never sends a hidden purchase date when taking stock into use', async () => {
    const person = user('owner');
    const tool = { ...CEMENT, category: 'tool', itemName: 'Fictional hammer', avgCostPaise: 5000 };
    let sent: unknown;
    const done = vi.fn();
    server.use(
      http.get('/api/stock/balances', () => HttpResponse.json([tool])),
      http.get('/api/site/people', () => HttpResponse.json([person])),
      http.post('/api/assets', async ({ request }) => { sent = await request.json(); return HttpResponse.json(asset(), { status: 201 }); }),
    );
    renderWithQuery(<AssetForm onDone={done} />);
    await userEvent.click(screen.getByText('Bought earlier / outside'));
    const date = screen.getByLabelText('Bought on');
    fireEvent.change(date, { target: { value: '2099-01-01' } });
    expect(screen.getByText('Choose today or an earlier date.')).toBeTruthy();
    fireEvent.change(date, { target: { value: '2020-04-11' } });
    await userEvent.click(screen.getByText('From site stock'));
    await screen.findByRole('option', { name: /Fictional hammer/ });
    await userEvent.selectOptions(screen.getByLabelText('Tool or machine in stock'), tool.itemId);
    await userEvent.selectOptions(screen.getByLabelText('Person'), person.id);
    await userEvent.click(screen.getByRole('button', { name: 'Add to register' }));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(sent).toMatchObject({ source: 'site_stock', acquiredOn: todayIst(), itemId: tool.itemId });
  });
});
