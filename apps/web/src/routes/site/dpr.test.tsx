import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

const today = todayIst();
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

function asUser(role: Parameters<typeof user>[0]) {
  const me = user(role);
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
  );
  return me;
}

const ramesh = { id: newId(), name: 'Ramesh Civil Works', trade: 'Civil', trades: 'Masonry', model: 'sqft_rate', active: true };
const cement = { id: newId(), name: 'Cement OPC 53 grade', uom: 'bag' };
const bricks = { id: newId(), name: 'Red bricks, first class', uom: 'nos' };
const norm = {
  id: newId(),
  name: 'Brickwork 230 mm, CM 1:6 (cement)',
  activityUom: 'cum',
  itemId: cement.id,
  itemCode: 'CEM-53',
  itemName: cement.name,
  itemUom: 'bag',
  qtyPerUnit: '1.300',
  tolerancePct: 5,
  active: true,
};
const woItemId = newId();
const context = {
  projectId: PROJECT.id,
  date: today,
  existing: null,
  direct: [
    { trade: 'Mason', headcount: 2 },
    { trade: 'Helper', headcount: 4 },
  ],
  received: [],
  issued: [
    { itemId: cement.id, itemName: cement.name, uom: 'bag', qty: '26.000' },
    { itemId: bricks.id, itemName: bricks.name, uom: 'nos', qty: '5200.000' },
  ],
  openHindrances: [],
  woItems: [
    {
      id: woItemId,
      description: 'Brickwork 230 mm in CM 1:6',
      uom: 'cum',
      normId: norm.id,
      workOrderId: newId(),
      woNo: 'WO/26-27/00001',
      woTitle: 'Brickwork and lintels',
      contractorId: ramesh.id,
      contractorName: ramesh.name,
    },
  ],
};

function detail(over: Record<string, unknown> = {}) {
  return {
    id: 'dpr-1',
    docNo: 'DPR/26-27/00001',
    projectId: PROJECT.id,
    projectCode: PROJECT.code,
    projectName: PROJECT.name,
    reportDate: today,
    weather: 'clear',
    weatherNote: null,
    machinery: null,
    notes: null,
    status: 'submitted',
    submittedAt: `${today}T12:00:00Z`,
    reviewedAt: null,
    createdBy: newId(),
    createdByName: 'Rakesh Yadav',
    createdAt: `${today}T11:00:00Z`,
    updatedAt: `${today}T12:00:00Z`,
    manpower: [
      { source: 'direct', contractorId: null, contractorName: null, trade: 'Mason', headcount: 2, note: null, live: false },
      { source: 'contractor', contractorId: ramesh.id, contractorName: ramesh.name, trade: 'Mason', headcount: 6, note: null, live: false },
    ],
    totalHeadcount: 8,
    work: [
      {
        lineNo: 1,
        activity: 'Brickwork 230 mm',
        location: 'First floor',
        qty: '15.600',
        uom: 'cum',
        pctComplete: 36,
        woItemId,
        woItemDescription: 'Brickwork 230 mm in CM 1:6',
        woNo: 'WO/26-27/00001',
        contractorId: ramesh.id,
        contractorName: ramesh.name,
        normId: norm.id,
        normName: norm.name,
      },
    ],
    materials: [],
    hindrances: [],
    alignment: [
      { contractorId: ramesh.id, contractorName: ramesh.name, itemId: cement.id, itemName: cement.name, uom: 'bag', normNames: norm.name, workQty: '15.600', expectedQty: '20.280', actualQty: '26.000', varianceBps: 2820, toleranceBps: 500, flag: 'over', live: false },
      { contractorId: ramesh.id, contractorName: ramesh.name, itemId: bricks.id, itemName: bricks.name, uom: 'nos', normNames: '', workQty: '0.000', expectedQty: '0.000', actualQty: '5200.000', varianceBps: null, toleranceBps: 0, flag: 'ok', live: false },
    ],
    received: [],
    issued: context.issued,
    attachments: [],
    history: [],
    ...over,
  };
}

describe('Daily report', () => {
  it('takes the contractor, unit and norm from the work-order line, wants a photo, then saves, uploads and submits', async () => {
    asUser('supervisor');
    const calls: Array<{ step: string; body?: unknown }> = [];
    server.use(
      http.get(`/api/projects/${PROJECT.id}/dpr-context/:date`, () => HttpResponse.json(context)),
      http.get('/api/contractors', () => HttpResponse.json([ramesh])),
      http.get('/api/norms', () => HttpResponse.json([norm])),
      http.post('/api/dpr', async ({ request }) => {
        calls.push({ step: 'create', body: await request.json() });
        return HttpResponse.json({ id: 'dpr-1' }, { status: 201 });
      }),
      http.post('/api/files', () => {
        calls.push({ step: 'photo' });
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
      http.post('/api/dpr/dpr-1/submit', () => {
        calls.push({ step: 'submit' });
        return HttpResponse.json(detail());
      }),
      http.get('/api/dpr/dpr-1', () => HttpResponse.json(detail())),
    );
    renderApp(`/dpr/new?projectId=${PROJECT.id}`);

    // Direct labour is read from attendance.
    expect(await screen.findByText('Mason')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Add work done' }));
    await userEvent.selectOptions(screen.getByLabelText('Work-order line (optional)'), woItemId);
    expect((screen.getByLabelText('What was done') as HTMLInputElement).value).toBe('Brickwork 230 mm in CM 1:6');
    expect((screen.getByLabelText('Unit') as HTMLInputElement).value).toBe('cum');
    expect((screen.getByLabelText('Contractor') as HTMLSelectElement).value).toBe(ramesh.id);
    expect((screen.getByLabelText('Material norm to check') as HTMLSelectElement).value).toBe(norm.id);
    await userEvent.type(screen.getByLabelText('Quantity'), '15.6');
    await userEvent.type(screen.getByLabelText('% complete'), '36');

    await userEvent.click(screen.getByRole('button', { name: 'Add a blocker' }));
    await userEvent.type(screen.getByLabelText('What happened'), 'Staircase drawing not clear');
    await userEvent.type(screen.getByLabelText('Hours lost'), '2');

    // No photo yet: submit is refused before anything is sent.
    await userEvent.click(screen.getByRole('button', { name: /^Submit/ }));
    expect(await screen.findByText(/Take a photo before submitting/)).toBeTruthy();
    expect(calls).toHaveLength(0);

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(['jpeg'], 'brickwork.jpg', { type: 'image/jpeg' }));
    await userEvent.click(screen.getByRole('button', { name: /^Submit/ }));

    await waitFor(() => expect(calls.map((c) => c.step)).toEqual(['create', 'photo', 'submit']));
    expect(calls[0]!.body).toMatchObject({
      projectId: PROJECT.id,
      reportDate: today,
      weather: 'clear',
      work: [{ activity: 'Brickwork 230 mm in CM 1:6', qty: '15.6', uom: 'cum', pctComplete: 36, woItemId, contractorId: ramesh.id, normId: norm.id }],
      hindrances: [{ category: 'material', description: 'Staircase drawing not clear', hoursLost: 2 }],
    });
    // Lands on the submitted report.
    expect(await screen.findByRole('heading', { name: new RegExp(PROJECT.name) })).toBeTruthy();
  });

  it('will not split more of a material than was issued that day', async () => {
    asUser('supervisor');
    const posts: unknown[] = [];
    server.use(
      http.get(`/api/projects/${PROJECT.id}/dpr-context/:date`, () => HttpResponse.json(context)),
      http.get('/api/contractors', () => HttpResponse.json([ramesh])),
      http.get('/api/norms', () => HttpResponse.json([norm])),
      http.post('/api/dpr', () => {
        posts.push('create');
        return HttpResponse.json({ id: 'dpr-1' }, { status: 201 });
      }),
    );
    renderApp(`/dpr/new?projectId=${PROJECT.id}`);

    // The first issue not yet allocated is offered with what is left of it.
    await userEvent.click(await screen.findByRole('button', { name: 'Allocate an issue' }));
    expect((screen.getByLabelText('Material') as HTMLSelectElement).value).toBe(cement.id);
    const qty = screen.getByLabelText('Qty (bag)') as HTMLInputElement;
    expect(qty.value).toBe('26');
    await userEvent.selectOptions(screen.getByLabelText('Used by'), ramesh.id);
    await userEvent.clear(qty);
    await userEvent.type(qty, '30');
    await userEvent.click(screen.getByRole('button', { name: /Save draft/ }));
    expect(await screen.findByText('Only 26 issued')).toBeTruthy();
    expect(posts).toHaveLength(0);
  });

  it('new report starts with issued material', async () => {
    asUser('supervisor');
    server.use(
      http.get(`/api/projects/${PROJECT.id}/dpr-context/:date`, () =>
        HttpResponse.json({
          ...context,
          issued: [{ itemId: cement.id, itemName: cement.name, uom: 'bag', qty: '50.000' }],
          issuedByContractor: [
            { itemId: cement.id, contractorId: ramesh.id, qty: '40.000' },
            { itemId: cement.id, contractorId: null, qty: '10.000' },
          ],
        }),
      ),
      http.get('/api/contractors', () => HttpResponse.json([ramesh])),
      http.get('/api/norms', () => HttpResponse.json([norm])),
    );
    renderApp(`/dpr/new?projectId=${PROJECT.id}`);

    await screen.findByText('Mason');
    const items = screen.getAllByLabelText('Material') as HTMLSelectElement[];
    expect(items.map((s) => s.value)).toEqual([cement.id, cement.id]);
    expect((screen.getAllByLabelText('Qty (bag)') as HTMLInputElement[]).map((i) => i.value)).toEqual(['40', '10']);
    await waitFor(() => expect((screen.getAllByLabelText('Used by') as HTMLSelectElement[]).map((s) => s.value)).toEqual([ramesh.id, '']));
  });

  // Review I-5: the day's return to stock is already taken off; the report shows both figures.
  it('new report starts with the net of the day\'s returns', async () => {
    asUser('supervisor');
    server.use(
      http.get(`/api/projects/${PROJECT.id}/dpr-context/:date`, () =>
        HttpResponse.json({
          ...context,
          issued: [{ itemId: cement.id, itemName: cement.name, uom: 'bag', qty: '12.000', issuedQty: '20.000', returnedQty: '8.000' }],
          issuedByContractor: [{ itemId: cement.id, contractorId: ramesh.id, qty: '12.000', issuedQty: '20.000', returnedQty: '8.000' }],
        }),
      ),
      http.get('/api/contractors', () => HttpResponse.json([ramesh])),
      http.get('/api/norms', () => HttpResponse.json([norm])),
    );
    renderApp(`/dpr/new?projectId=${PROJECT.id}`);
    expect(await screen.findByText('20 issued, 8 returned')).toBeTruthy();
    expect((screen.getAllByLabelText('Qty (bag)') as HTMLInputElement[]).map((i) => i.value)).toEqual(['12']);
  });

  it('draft with rows is not overwritten', async () => {
    const me = asUser('supervisor');
    const draft = detail({
      status: 'draft',
      docNo: null,
      createdBy: me.id,
      materials: [{ lineNo: 1, itemId: cement.id, itemName: cement.name, uom: 'bag', qty: '5.000', contractorId: ramesh.id, contractorName: ramesh.name, note: null }],
    });
    server.use(
      http.get('/api/dpr/dpr-1', () => HttpResponse.json(draft)),
      http.get(`/api/projects/${PROJECT.id}/dpr-context/:date`, () =>
        HttpResponse.json({
          ...context,
          existing: { id: 'dpr-1', status: 'draft' },
          issuedByContractor: [
            { itemId: cement.id, contractorId: ramesh.id, qty: '20.000' },
            { itemId: cement.id, contractorId: null, qty: '6.000' },
          ],
        }),
      ),
      http.get('/api/contractors', () => HttpResponse.json([ramesh])),
      http.get('/api/norms', () => HttpResponse.json([norm])),
    );
    renderApp('/dpr/dpr-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit draft' }));
    await screen.findByLabelText('Material');
    expect(screen.getAllByLabelText('Material')).toHaveLength(1);
    expect((screen.getByLabelText('Qty (bag)') as HTMLInputElement).value).toBe('5.000');
  });

  it('shows the contractor alignment: over the norm in red, material with no norm as such', async () => {
    asUser('manager');
    server.use(http.get('/api/dpr/dpr-1', () => HttpResponse.json(detail())));
    renderApp('/dpr/dpr-1');

    const table = await screen.findByRole('table', { name: 'Contractor alignment' });
    const rows = within(table).getAllByRole('row');
    expect(within(rows[1]!).getByText('Over norm')).toBeTruthy();
    expect(within(rows[1]!).getByText('+28.2%')).toBeTruthy();
    expect(within(rows[2]!).getByText('No norm set')).toBeTruthy();
    expect(within(rows[2]!).queryByText('Within norm')).toBeNull();
  });
});
