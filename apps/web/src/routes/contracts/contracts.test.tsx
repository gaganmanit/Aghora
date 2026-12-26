import { tdsSectionLabel } from '@aghora/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { ME_KEY } from '../../auth';
import { makeRouter } from '../../router';
import { woKey } from './types';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, testQueryClient } from '../../test-utils';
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
    http.get('/api/work-orders/:id/quality-holds', () => HttpResponse.json({ failures: [] })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/wastage/recoverable', ({ request }) => HttpResponse.json({ contractorId: new URL(request.url).searchParams.get('contractorId'), totalPaise: 0, recoveries: [] })),
  );
  return me;
}

const contractorId = newId();
const accountantId = newId();

/** An issued plaster order (two area lines) as a supervisor sees it: no rates. */
const plasterWo = {
  id: newId(),
  docNo: 'WO/26-27/00002',
  contractorId,
  contractorName: 'Sunil Kumar Plaster Works',
  projectId: PROJECT.id,
  projectCode: PROJECT.code,
  projectName: PROJECT.name,
  rateCardId: null,
  rateCardTitle: null,
  contractModel: 'labour_only',
  title: 'Internal and ceiling plaster, ground floor',
  scope: null,
  woDate: '2026-11-22',
  startDate: null,
  endDate: null,
  status: 'posted',
  workStatus: 'open',
  closeReason: null,
  closedAt: null,
  issuedAt: '2026-11-22T05:00:00Z',
  createdBy: accountantId,
  createdAt: '2026-11-22T05:00:00Z',
  updatedAt: '2026-11-22T05:00:00Z',
  itemCount: 2,
  contractor: { name: 'Sunil Kumar Plaster Works', gstin: null, pan: null, stateCode: null, phone: '9752098765', address: null },
  site: { code: PROJECT.code, name: PROJECT.name, siteAddress: 'Bhopal', stateCode: '23' },
  items: [
    { id: newId(), lineNo: 1, rateItemId: newId(), description: 'Internal plaster 12 mm', uom: 'sqft', measureType: 'area', qty: '6500.000', normId: null, normName: null, verifiedQty: '104.400', pendingQty: '0.000', billedQty: '0.000', reportedQty: '0.000', unbilledQty: '104.400', exceeds: false },
    { id: newId(), lineNo: 2, rateItemId: newId(), description: 'Ceiling plaster 6 mm', uom: 'sqft', measureType: 'area', qty: '2100.000', normId: null, normName: null, verifiedQty: '0.000', pendingQty: '0.000', billedQty: '0.000', reportedQty: '0.000', unbilledQty: '0.000', exceeds: false },
  ],
  milestones: [],
  measurements: [],
  history: [],
  attachments: [],
};

describe('Measurement book', () => {
  function mbHandlers(posts: unknown[]) {
    server.use(
      http.get('/api/work-orders', () => HttpResponse.json([plasterWo])),
      http.get(`/api/work-orders/${plasterWo.id}`, () => HttpResponse.json(plasterWo)),
      http.get('/api/measurements/:id', ({ params }) => HttpResponse.json({
        id: params.id, status: 'draft', workOrderId: plasterWo.id, woNo: plasterWo.docNo,
        woTitle: plasterWo.title, contractorName: plasterWo.contractorName, projectName: PROJECT.name,
        mbDate: today, createdAt: `${today}T05:00:00Z`, lines: [], abstract: [], attachments: [], history: [],
      })),
      http.post('/api/measurements', async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
    );
  }

  it('works out wall areas and deductions as dimensions are typed, and saves the rows', async () => {
    asUser('supervisor');
    const posts: unknown[] = [];
    mbHandlers(posts);
    renderApp(`/measurements/new?workOrderId=${plasterWo.id}`);

    const item = await screen.findByLabelText('Item of work');
    await userEvent.selectOptions(item, plasterWo.items[0]!.id);
    await userEvent.type(screen.getByLabelText('Location'), 'GF, living room');
    await userEvent.click(screen.getByRole('tab', { name: 'Wall · L × H' }));
    await userEvent.clear(screen.getByLabelText('Nos'));
    await userEvent.type(screen.getByLabelText('Nos'), '4');
    await userEvent.type(screen.getByLabelText('Length (m)'), '5.4');
    await userEvent.type(screen.getByLabelText('Height (m)'), '3');
    // 4 × 5.4 × 3 = 64.8 sqft, worked out as it is typed.
    expect(await screen.findAllByText(/64\.8 sqft/)).not.toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: 'Add a deduction' }));
    const nos = screen.getAllByLabelText('Nos');
    await userEvent.clear(nos[1]!);
    await userEvent.type(nos[1]!, '2');
    await userEvent.type(screen.getAllByLabelText('Length (m)')[1]!, '1.2');
    await userEvent.type(screen.getAllByLabelText('Height (m)')[1]!, '1.5');
    await userEvent.type(screen.getByLabelText('What is deducted'), 'Windows W1');
    // The deduction (2 × 1.2 × 1.5 = 3.6) comes off: 61.2 sqft on this sheet.
    expect(await screen.findAllByText(/61\.2 sqft/)).not.toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: /Save draft/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({
      workOrderId: plasterWo.id,
      mbDate: today,
      lines: [
        { woItemId: plasterWo.items[0]!.id, location: 'GF, living room', nos: '4', length: '5.4', breadth: null, height: '3', deduction: false },
        { woItemId: plasterWo.items[0]!.id, location: 'GF, living room', description: 'Windows W1', nos: '2', length: '1.2', breadth: null, height: '1.5', deduction: true },
      ],
    });
  });

  it('will not submit a sheet without a photo of the work', async () => {
    asUser('supervisor');
    const posts: unknown[] = [];
    mbHandlers(posts);
    renderApp(`/measurements/new?workOrderId=${plasterWo.id}`);

    await userEvent.selectOptions(await screen.findByLabelText('Item of work'), plasterWo.items[1]!.id);
    await userEvent.type(screen.getByLabelText('Length (m)'), '5.4');
    await userEvent.type(screen.getByLabelText('Breadth (m)'), '4.8');
    await userEvent.click(screen.getByRole('button', { name: /^Submit/ }));

    expect(await screen.findByText(/Take a photo of the work before submitting/)).toBeTruthy();
    expect(posts).toHaveLength(0);
  });
});

describe('RA bill', () => {
  const woId = newId();
  const preview = {
    workOrderId: woId,
    contractorId,
    projectId: PROJECT.id,
    billDate: today,
    fy: '26-27',
    contractorBillNo: null,
    placeOfSupply: '23',
    interState: false,
    gstRegistered: true,
    itcEligible: true,
    retentionBps: 500,
    tdsSection: '194C-OTH',
    tdsBps: 200,
    previousGrossPaise: 36174960,
    grossPaise: 6630120,
    cgstPaise: 596711,
    sgstPaise: 596711,
    igstPaise: 0,
    roundOffPaise: -42,
    totalPaise: 7823500,
    retentionPaise: 331506,
    tdsPaise: 132602,
    advanceRecoveryPaise: 663012,
    deductionsPaise: 0,
    netPayablePaise: 6696380,
    notes: null,
    lines: [
      { lineNo: 1, woItemId: newId(), description: 'Brickwork 230 mm in CM 1:6', uom: 'cum', ratePaise: 540000, gstBps: 1800, prevQty: '62.424', thisQty: '9.798', taxablePaise: 5290920, cgstPaise: 476183, sgstPaise: 476183, igstPaise: 0, contractQty: '185.000', cumulativeQty: '72.222' },
      { lineNo: 2, woItemId: newId(), description: 'Brickwork 115 mm partition in CM 1:4', uom: 'sqm', ratePaise: 62000, gstBps: 1800, prevQty: '28.800', thisQty: '21.600', taxablePaise: 1339200, cgstPaise: 120528, sgstPaise: 120528, igstPaise: 0, contractQty: '420.000', cumulativeQty: '50.400' },
    ],
    measurements: [{ id: newId(), docNo: 'MB/26-27/00004', mbDate: '2026-12-10' }],
    advance: { agreedPaise: 10000000, outstandingPaise: 6382504, onLedgerPaise: 6382504, defaultPaise: 663012 },
  };
  const wo = { ...plasterWo, id: woId, docNo: 'WO/26-27/00001', contractorName: 'Ramesh Civil Works', title: 'Brickwork and lintels' };

  function total(label: string | RegExp): string {
    const dt = within(screen.getByRole('region', { name: 'Bill totals' })).getByText(label);
    return dt.nextElementSibling!.textContent!;
  }

  it('bills the verified quantity, recovers the advance and deductions, and submits', async () => {
    const me = asUser('accountant');
    // What the server answers once the bill is submitted: the full bill, as the detail page shows it.
    const submitted = {
      ...preview,
      id: 'ra-1',
      docNo: null,
      raSeq: 2,
      woNo: wo.docNo,
      woTitle: wo.title,
      woDate: wo.woDate,
      woValuePaise: 145_000_000,
      contractorName: wo.contractorName,
      contractModel: wo.contractModel,
      projectCode: PROJECT.code,
      projectName: PROJECT.name,
      advanceRecoveryPaise: 1_000_000,
      deductionsPaise: 102_000,
      netPayablePaise: 6_257_392,
      lines: preview.lines.map((l) => ({ ...l, measureType: 'volume' })),
      deductions: [{ lineNo: 1, kind: 'wastage', reason: '120 bricks broken beyond the norm', amountPaise: 102_000 }],
      cumulativeGrossPaise: preview.previousGrossPaise + preview.grossPaise,
      journalEntryId: null,
      contractor: wo.contractor,
      site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
      status: 'submitted',
      createdBy: me.id,
      createdByName: me.name,
      createdAt: `${today}T05:00:00Z`,
      attachments: [],
      history: [],
    };
    const calls: Array<{ url: string; body: unknown }> = [];
    server.use(
      http.get('/api/work-orders', () => HttpResponse.json([wo])),
      http.get(`/api/work-orders/${woId}/ra-preview`, () => HttpResponse.json(preview)),
      http.get('/api/contracts/summary', () => HttpResponse.json({})),
      http.post('/api/ra-bills', async ({ request }) => {
        calls.push({ url: 'create', body: await request.json() });
        return HttpResponse.json({ id: 'ra-1' }, { status: 201 });
      }),
      http.post('/api/ra-bills/ra-1/submit', () => {
        calls.push({ url: 'submit', body: null });
        return HttpResponse.json(submitted);
      }),
      http.get('/api/ra-bills/ra-1', () => HttpResponse.json(submitted)),
    );
    renderApp(`/ra-bills/new?workOrderId=${woId}`);

    expect(await screen.findByText('Brickwork 230 mm in CM 1:6')).toBeTruthy();
    expect(screen.getByText(/MB\/26-27\/00004/)).toBeTruthy();
    expect(total('Gross value of work')).toBe('₹66,301.20');
    expect(total('Retention 5%')).toBe('− ₹3,315.06');
    // Pass 9, 3.8: the section is named with tdsSectionLabel (the section 393 note).
    expect(total(`TDS 2% under ${tdsSectionLabel('194C-OTH')}`)).toBe('− ₹1,326.02');
    expect(total('Advance recovered')).toBe('− ₹6,630.12');
    expect(total('Net payable')).toBe('₹66,963.80');

    // Recover ₹10,000 of the advance instead of the suggested 10%, and a wastage deduction.
    const advance = screen.getByLabelText(/^Advance recovered/);
    await userEvent.clear(advance);
    await userEvent.type(advance, '10000');
    await userEvent.click(screen.getByRole('button', { name: 'Add a deduction' }));
    await userEvent.type(screen.getByLabelText('Reason'), '120 bricks broken beyond the norm');
    await userEvent.type(screen.getByLabelText(/^Amount/), '1020');
    await waitFor(() => expect(total('Net payable')).toBe('₹62,573.92'));

    await userEvent.click(screen.getByRole('button', { name: /^Submit/ }));
    await waitFor(() => expect(calls.map((c) => c.url)).toEqual(['create', 'submit']));
    expect(calls[0]!.body).toMatchObject({
      workOrderId: woId,
      billDate: today,
      advanceRecoveryPaise: 1000000,
      deductions: [{ kind: 'wastage', reason: '120 bricks broken beyond the norm', amountPaise: 102000 }],
    });
    // Lands on the submitted bill.
    expect(await screen.findByRole('heading', { name: /RA bill 2/ })).toBeTruthy();
  });

  it("offers the contractor's recoverable site wastage as deduction lines, in full", async () => {
    const me = asUser('accountant');
    const wasteId = newId();
    const calls: unknown[] = [];
    const draft = {
      ...preview,
      id: 'ra-1',
      docNo: null,
      raSeq: 2,
      woNo: wo.docNo,
      woTitle: wo.title,
      woDate: wo.woDate,
      woValuePaise: 145_000_000,
      contractorName: wo.contractorName,
      contractModel: wo.contractModel,
      projectCode: PROJECT.code,
      projectName: PROJECT.name,
      deductionsPaise: 200_000,
      netPayablePaise: 6_496_380,
      lines: preview.lines.map((l) => ({ ...l, measureType: 'volume' })),
      deductions: [{ lineNo: 1, kind: 'wastage', reason: 'WS/26-27/00003: 5 bag Cement OPC 53, handling', amountPaise: 200_000, recoveryId: wasteId }],
      cumulativeGrossPaise: preview.previousGrossPaise + preview.grossPaise,
      journalEntryId: null,
      contractor: wo.contractor,
      site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
      status: 'draft',
      createdBy: me.id,
      createdByName: me.name,
      createdAt: `${today}T05:00:00Z`,
      attachments: [],
      history: [],
    };
    server.use(
      http.get('/api/work-orders', () => HttpResponse.json([wo])),
      http.get(`/api/work-orders/${woId}/ra-preview`, () => HttpResponse.json(preview)),
      http.get('/api/wastage/recoverable', ({ request }) => {
        expect(new URL(request.url).searchParams.get('contractorId')).toBe(contractorId);
        return HttpResponse.json({
          contractorId,
          totalPaise: 350_000,
          recoveries: [
            { id: wasteId, projectId: PROJECT.id, projectCode: PROJECT.code, sourceType: 'wastage', sourceNo: 'WS/26-27/00003', description: '5 bag Cement OPC 53, handling', amountPaise: 200_000, createdAt: `${today}T05:00:00Z`, heldBy: null },
            { id: newId(), projectId: PROJECT.id, projectCode: PROJECT.code, sourceType: 'asset_writeoff', sourceNo: 'AW/26-27/00001', description: '1 × Spade lost', amountPaise: 150_000, createdAt: `${today}T05:00:00Z`, heldBy: { raBillId: newId(), raSeq: 4, status: 'draft' } },
          ],
        });
      }),
      http.post('/api/ra-bills', async ({ request }) => {
        calls.push(await request.json());
        return HttpResponse.json(draft, { status: 201 });
      }),
      http.get('/api/ra-bills/ra-1', () => HttpResponse.json(draft)),
    );
    renderApp(`/ra-bills/new?workOrderId=${woId}`);

    const waste = await screen.findByRole('checkbox', { name: /WS\/26-27\/00003/ });
    expect(screen.getByText(/Recoverable from site stock/)).toBeTruthy();
    // The lost spade is already on another RA bill.
    expect((screen.getByRole('checkbox', { name: /AW\/26-27\/00001/ }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/on RA bill 4 \(draft\)/)).toBeTruthy();

    await userEvent.click(waste);
    expect((screen.getByLabelText('Reason') as HTMLInputElement).value).toBe('WS/26-27/00003: 5 bag Cement OPC 53, handling');
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).disabled).toBe(true);
    await waitFor(() => expect(total('Net payable')).toBe('₹64,963.80'));

    await userEvent.click(screen.getByRole('button', { name: /Save draft/ }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ deductions: [{ kind: 'wastage', reason: 'WS/26-27/00003: 5 bag Cement OPC 53, handling', amountPaise: 200_000, recoveryId: wasteId }] });
  });

  it('takes a ticked recovery off the bill when it is unticked', async () => {
    asUser('accountant');
    server.use(
      http.get('/api/work-orders', () => HttpResponse.json([wo])),
      http.get(`/api/work-orders/${woId}/ra-preview`, () => HttpResponse.json(preview)),
      http.get('/api/wastage/recoverable', () =>
        HttpResponse.json({
          contractorId,
          totalPaise: 200_000,
          recoveries: [{ id: newId(), projectId: PROJECT.id, projectCode: PROJECT.code, sourceType: 'wastage', sourceNo: 'WS/26-27/00003', description: 'Cement', amountPaise: 200_000, createdAt: `${today}T05:00:00Z`, heldBy: null }],
        }),
      ),
    );
    renderApp(`/ra-bills/new?workOrderId=${woId}`);
    const waste = await screen.findByRole('checkbox', { name: /WS\/26-27\/00003/ });
    await userEvent.click(waste);
    expect(screen.getByLabelText('Reason')).toBeTruthy();
    await userEvent.click(waste);
    expect(screen.queryByLabelText('Reason')).toBeNull();
    expect(total('Net payable')).toBe('₹66,963.80');
  });

  it('will not recover more advance than is still outstanding', async () => {
    asUser('accountant');
    const calls: unknown[] = [];
    server.use(
      http.get('/api/work-orders', () => HttpResponse.json([wo])),
      http.get(`/api/work-orders/${woId}/ra-preview`, () => HttpResponse.json(preview)),
      http.post('/api/ra-bills', () => {
        calls.push('create');
        return HttpResponse.json({ id: 'ra-1' }, { status: 201 });
      }),
    );
    renderApp(`/ra-bills/new?workOrderId=${woId}`);

    const advance = await screen.findByLabelText(/^Advance recovered/);
    await userEvent.clear(advance);
    await userEvent.type(advance, '70000');
    await userEvent.click(screen.getByRole('button', { name: /Save draft/ }));
    expect(await screen.findByText('At most ₹63,825.04 is still to be recovered')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});

describe('Work order approval', () => {
  const pending = {
    ...plasterWo,
    id: newId(),
    docNo: null,
    status: 'verified',
    issuedAt: null,
    valuePaise: 46720000,
    retentionBps: 500,
    advancePaise: 0,
    advanceRecoveryBps: 0,
    tdsSection: '194C-OTH',
    terms: null,
    hasRateOverride: true,
    raBills: [],
    createdByName: 'Neha Jain',
    createdByRole: 'accountant',
    items: [
      {
        ...plasterWo.items[0]!,
        ratePaise: 2000,
        cardRatePaise: 2200,
        gstBps: 1800,
        sac: '995454',
        amountPaise: 13000000,
        rateOverride: true,
        verifiedQty: '0.000',
        unbilledQty: '0.000',
        verifiedValuePaise: 0,
      },
    ],
  };

  const revision = '2026-12-12T05:33:00.000Z';
  const url = '/api/work-orders/' + pending.id;
  const pinned = (req: Request, actor: string, at = pending.updatedAt) => {
    expect(req.headers.get('if-match')).toBe(JSON.stringify(at));
    expect(req.headers.get('x-expected-operator-id')).toBe(actor);
  };
  const openOrder = () => {
    const client = testQueryClient();
    const router = makeRouter(client, createMemoryHistory({ initialEntries: ['/work-orders/' + pending.id] }));
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    return client;
  };

  it('drops old approval wording when a different verified revision is displayed', async () => {
    const owner = asUser('owner');
    let order = pending;
    const sent: Request[] = [];
    server.use(
      http.get(url, () => HttpResponse.json(order)),
      http.post(url + '/approve', ({ request }) => { sent.push(request); return HttpResponse.json(order); }),
    );
    const qc = openOrder();
    const approve = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Approve and issue' }));
      return within(await screen.findByRole('dialog', { name: 'Approve with changed rates?' }));
    };
    const first = await approve();
    await userEvent.type(first.getByLabelText('Why are these rates accepted?'), 'First rate');
    order = { ...pending, title: 'Changed scope', updatedAt: revision, valuePaise: 53910000 };
    await act(async () => { await qc.invalidateQueries({ queryKey: woKey(pending.id) }); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toHaveLength(0);
    const second = await approve();
    const reason = second.getByLabelText('Why are these rates accepted?');
    expect(reason).toHaveProperty('value', '');
    await userEvent.type(reason, 'Second rate');
    await userEvent.click(second.getByRole('button', { name: 'Approve and issue' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    pinned(sent[0]!, owner.id, revision);
    expect(await sent[0]!.json()).toEqual({ comment: 'Second rate' });
    expect(await screen.findByText('Work order approval recorded')).toBeTruthy();
  });

  it('sends both guards on approval without an override and refreshes on a conflict', async () => {
    const owner = asUser('owner');
    const sent: Request[] = [];
    server.use(
      http.get(url, () => HttpResponse.json({ ...pending, hasRateOverride: false,
        ...(sent.length ? { updatedAt: revision, title: 'Revised ceiling scope' } : {}) })),
      http.post(url + '/approve', ({ request }) => {
        sent.push(request);
        return HttpResponse.json({ code: 'WO_CHANGED', message: 'This work order changed.' }, { status: 409 });
      }),
    );
    openOrder();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve and issue' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    pinned(sent[0]!, owner.id);
    expect(await screen.findByText('Revised ceiling scope')).toBeTruthy();
    expect(sent).toHaveLength(1);
  });

  it('drops an issued order when the supervisor moves sites and checks again on return', async () => {
    const me = asUser('supervisor');
    me.projectIds = [plasterWo.projectId];
    let reads = 0;
    const site = { ...plasterWo, id: pending.id };
    server.use(http.get(url, () => {
      reads++;
      return HttpResponse.json({ ...site, title: reads === 1 ? 'First site scope' : 'Current site scope' });
    }));
    const qc = openOrder();
    await screen.findByText('First site scope');
    await act(async () => { qc.setQueryData(ME_KEY, { ...me, projectIds: [newId()] }); });
    await waitFor(() => expect(screen.queryByText('First site scope')).toBeNull());
    expect(screen.queryByText('Current site scope')).toBeNull();
    await act(async () => { qc.setQueryData(ME_KEY, { ...me, projectIds: [plasterWo.projectId] }); });
    expect(await screen.findByText('Current site scope')).toBeTruthy();
    expect(reads).toBeGreaterThan(1);
  });

  it('does not allow an account switch to submit an open approval', async () => {
    asUser('owner');
    server.use(http.get(url, () => HttpResponse.json(pending)));
    const qc = openOrder();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve and issue' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Why are these rates accepted?'), 'Original operator');
    await act(async () => { qc.setQueryData(ME_KEY, user('owner')); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each(['close', 'milestone'])('pins the reviewed order on %s', async kind => {
    const me = asUser('manager');
    const sent: Request[] = [];
    const milestone = { id: newId(), lineNo: 1, name: 'Kitchen plaster', status: 'pending', shareBps: null, dueDate: null, achievedOn: null, note: null };
    const order = { ...pending, status: 'posted', docNo: 'WO/26-27/00007', milestones: [milestone] };
    server.use(
      http.get(url, () => HttpResponse.json(order)),
      http.post(url + (kind === 'close' ? '/close' : '/milestones/' + milestone.id + '/achieve'), ({ request }) => {
        sent.push(request); return HttpResponse.json(order);
      }),
    );
    openOrder();
    await userEvent.click(await screen.findByRole('button', { name: kind === 'close' ? 'Close order' : 'Mark done' }));
    const dialog = within(await screen.findByRole('dialog'));
    if (kind === 'close') await userEvent.type(dialog.getByLabelText('Reason'), 'Plaster finished');
    await userEvent.click(dialog.getByRole('button', { name: kind === 'close' ? 'Close order' : 'Mark achieved' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    pinned(sent[0]!, me.id);
  });

  const closureSheet = () => ({
    id: newId(),
    status: 'posted',
    docNo: 'MB/26-27/01234',
    mbDate: today,
    raBillId: null,
    raBillNo: null,
    lineCount: 1,
  });

  it('shows verified sheets awaiting billing and keeps milestone recording independent of closure', async () => {
    asUser('manager');
    const first = closureSheet();
    const billed = { ...closureSheet(), docNo: 'MB/26-27/01235', raBillId: newId(), raBillNo: 'RA/26-27/01235' };
    const milestone = {
      id: newId(),
      lineNo: 1,
      name: 'Plaster complete',
      status: 'pending',
      shareBps: null,
      dueDate: null,
      achievedOn: null,
      note: null,
    };
    const order = { ...pending, status: 'posted', docNo: 'WO/26-27/00901', measurements: [first, billed], milestones: [milestone] };
    server.use(http.get(url, () => HttpResponse.json(order)));
    openOrder();
    const review = within(await screen.findByRole('region', { name: 'Verified work awaiting billing' }));
    expect(review.getByRole('link', { name: first.docNo }).getAttribute('href')).toBe('/measurements/' + first.id);
    expect(review.queryByText(billed.docNo)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close order' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy();
  });

  it('locks the close dialog when a newly verified sheet arrives without changing the order revision', async () => {
    asUser('owner');
    const measurements: ReturnType<typeof closureSheet>[] = [];
    const order = { ...pending, status: 'posted', docNo: 'WO/26-27/00903', measurements };
    server.use(http.get(url, () => HttpResponse.json(order)));
    const client = openOrder();
    await userEvent.click(await screen.findByRole('button', { name: 'Close order' }));
    await screen.findByRole('dialog');
    const sheet = closureSheet();
    measurements.push(sheet);
    await act(async () => {
      await client.refetchQueries({ queryKey: woKey(order.id) });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('region', { name: 'Verified work awaiting billing' })).toBeTruthy();
    measurements.splice(0);
    await act(async () => {
      await client.refetchQueries({ queryKey: woKey(order.id) });
    });
    await screen.findByRole('button', { name: 'Close order' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('reloads the work order when a close request finds newly verified work', async () => {
    asUser('owner');
    const measurements: ReturnType<typeof closureSheet>[] = [];
    const order = { ...pending, status: 'posted', docNo: 'WO/26-27/00904', measurements };
    let writes = 0;
    server.use(
      http.get(url, () => HttpResponse.json(order)),
      http.post(url + '/close', () => {
        writes++;
        measurements.push(closureSheet());
        return HttpResponse.json({ code: 'UNBILLED_MEASUREMENTS', message: 'Verified work must be reviewed' }, { status: 409 });
      }),
    );
    openOrder();
    await userEvent.click(await screen.findByRole('button', { name: 'Close order' }));
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.type(dialog.getByLabelText('Reason'), 'Site complete');
    await userEvent.click(dialog.getByRole('button', { name: 'Close order' }));
    await screen.findByRole('region', { name: 'Verified work awaiting billing' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes).toBe(1);
  });

  it('flags a bill released after closure for office review without reopening the order', async () => {
    asUser('accountant');
    const sheet = closureSheet();
    const order = { ...pending, status: 'posted', workStatus: 'closed', closeReason: 'Billed in full', closedAt: revision, docNo: 'WO/26-27/00902', measurements: [sheet] };
    server.use(http.get(url, () => HttpResponse.json(order)));
    openOrder();
    const review = within(await screen.findByRole('region', { name: 'Unbilled work on a closed order' }));
    expect(screen.getByText('Reason recorded at closure')).toBeTruthy();
    expect(screen.getByText('Billed in full')).toBeTruthy();
    expect(review.getByRole('link', { name: sheet.docNo }).getAttribute('href')).toBe('/measurements/' + sheet.id);
    expect(screen.queryByRole('link', { name: 'New RA bill' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close order' })).toBeNull();
  });

  it('keeps office billing prompts off a site supervisor’s work order', async () => {
    const actor = asUser('supervisor');
    actor.projectIds = [PROJECT.id];
    const order = { ...plasterWo, id: pending.id, measurements: [closureSheet()] };
    server.use(http.get(url, () => HttpResponse.json(order)));
    openOrder();
    await screen.findByText(order.title);
    expect(screen.queryByRole('region', { name: 'Verified work awaiting billing' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'New RA bill' })).toBeNull();
  });

  it('identifies work order retention as deductions on bills, since releases are recorded against the project and party', async () => {
    asUser('accountant');
    const posted = { ...pending, status: 'posted', docNo: 'WO/26-27/00009', issuedAt: '2026-12-10T12:00:00Z', retentionHeldPaise: 18000 };
    server.use(http.get(`/api/work-orders/${pending.id}`, () => HttpResponse.json(posted)));
    renderApp(`/work-orders/${pending.id}`);
    expect(await screen.findByText('Retention deducted')).toBeTruthy();
    expect(screen.queryByText('Retention held')).toBeNull();
  });

  it('asks the owner why changed rates are accepted before issuing the order', async () => {
    asUser('owner');
    const approvals: unknown[] = [];
    server.use(
      http.get(`/api/work-orders/${pending.id}`, () => HttpResponse.json(pending)),
      http.post(`/api/work-orders/${pending.id}/approve`, async ({ request }) => {
        approvals.push(await request.json());
        return HttpResponse.json({ ...pending, status: 'posted' });
      }),
    );
    renderApp(`/work-orders/${pending.id}`);

    await userEvent.click(await screen.findByRole('button', { name: 'Approve and issue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve with changed rates?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and issue' }));
    expect(approvals).toHaveLength(0);

    await userEvent.type(within(dialog).getByLabelText('Why are these rates accepted?'), 'Rate agreed lower as we supply scaffolding');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and issue' }));
    await waitFor(() => expect(approvals).toEqual([{ comment: 'Rate agreed lower as we supply scaffolding' }]));
  });
});

describe('Work order quality holds', () => {
  const inspectionId = newId();
  const stage = 'North wing plaster';
  const order = {
    ...plasterWo,
    milestones: [{ id: newId(), name: stage, status: 'pending', shareBps: null, dueDate: null, achievedOn: null, note: null }],
  };
  const path = `/api/work-orders/${order.id}`;
  const held = { failures: [{ inspectionId, docNo: 'QA/26-27/00412', milestone: stage, location: 'Flat 201', inspectionDate: '2026-12-10' }] };
  beforeEach(() => {
    server.use(http.get(path, () => HttpResponse.json(order)));
  });

  it('takes the office to the failed inspection and refreshes after sign-off', async () => {
    asUser('manager');
    let cleared = false;
    server.use(http.get(path + '/quality-holds', () => HttpResponse.json(cleared ? { failures: [] } : held)));
    renderApp('/work-orders/' + order.id);
    expect(await screen.findByText('Quality hold on this work order')).toBeTruthy();
    expect(screen.getByRole('link', { name: /QA\/26-27\/00412/ }).getAttribute('href')).toBe('/quality/' + inspectionId);
    expect(screen.getByText(/Flat 201/)).toBeTruthy();
    cleared = true;
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.queryByText('Quality hold on this work order')).toBeNull());
  });

  it('allows a retry when the office cannot retrieve the inspection list', async () => {
    asUser('owner');
    server.use(http.get(path + '/quality-holds', () => new HttpResponse(null, { status: 503 })));
    renderApp('/work-orders/' + order.id);
    expect(await screen.findByText('Quality check unavailable')).toBeTruthy();
    server.use(http.get(path + '/quality-holds', () => HttpResponse.json(held)));
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Quality hold on this work order')).toBeTruthy();
  });

  it('does not request office-only billing holds on a supervisor work order', async () => {
    asUser('supervisor').projectIds = [order.projectId];
    let reads = 0;
    server.use(http.get(path + '/quality-holds', () => { reads++; return HttpResponse.json(held); }));
    renderApp('/work-orders/' + order.id);
    expect(await screen.findByText(stage)).toBeTruthy();
    expect(reads).toBe(0);
    expect(screen.queryByText('Quality hold on this work order')).toBeNull();
  });
});
