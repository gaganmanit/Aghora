import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, renderWithQuery } from '../../test-utils';
import { WastageForm } from './WastageForm';
import type { AssetDetail, AuditDetail } from './types';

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
