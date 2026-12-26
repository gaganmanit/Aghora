import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import { todayIst } from '../../workflow';
import { WoForm } from './WoForm';
import { woKey, type WoDetail } from './types';
import { WoDetailPage } from './WoDetailPage';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children, ...props }: { to: string; children: import('react').ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));
const server = setupServer(),
  owner = user('owner'),
  contractorId = newId(),
  cardId = newId(),
  rateId = newId(),
  woId = newId(),
  r1 = '2026-12-13T01:00:00.000Z',
  r2 = '2026-12-13T01:00:01.000Z',
  r3 = '2026-12-13T01:00:02.000Z';
let actor = owner,
  saved: WoDetail,
  posts: Array<{ method: string; body: any; headers: Headers }>,
  readStatus: number,
  masterStatus: number,
  saveMode: 'ok' | 'conflict' | 'lost-before' | 'lost-after';
const contractor = {
  id: contractorId,
  name: 'Fictional scoped contractor',
  active: true,
  model: 'sqft_rate',
  defaultRetentionBps: 0,
  tdsSection: null,
};
const card = {
  id: cardId,
  contractorId,
  title: 'Fictional scoped rates',
  validFrom: todayIst(),
  notes: null,
  active: true,
  items: [
    {
      id: rateId,
      rateCardId: cardId,
      lineNo: 1,
      description: 'Fictional wall work',
      uom: 'sqft',
      measureType: 'direct',
      ratePaise: 10000,
      gstBps: 0,
      sac: null,
      normId: null,
      active: true,
    },
  ],
};
const makeOrder = (): WoDetail => ({
  id: woId,
  docNo: null,
  contractorId,
  contractorName: contractor.name,
  projectId: PROJECT.id,
  projectCode: PROJECT.code,
  projectName: PROJECT.name,
  rateCardId: cardId,
  rateCardTitle: card.title,
  contractModel: 'sqft_rate',
  title: 'Original work order',
  scope: 'Original scope',
  woDate: todayIst(),
  startDate: null,
  endDate: null,
  retentionBps: 0,
  advancePaise: 0,
  advanceRecoveryBps: 0,
  tdsSection: null,
  terms: 'Original terms',
  valuePaise: 1000000,
  status: 'draft',
  workStatus: 'open',
  closeReason: null,
  closedAt: null,
  issuedAt: null,
  createdBy: owner.id,
  createdAt: r1,
  updatedAt: r1,
  contractor: { name: contractor.name, gstin: null, pan: null, stateCode: '23', phone: null, address: null },
  site: { code: PROJECT.code, name: PROJECT.name, siteAddress: PROJECT.siteAddress, stateCode: '23' },
  items: [
    {
      id: newId(),
      lineNo: 1,
      rateItemId: rateId,
      description: card.items[0]!.description,
      uom: 'sqft',
      measureType: 'direct',
      qty: '100.000',
      ratePaise: 10000,
      cardRatePaise: 10000,
      gstBps: 0,
      sac: null,
      normId: null,
      normName: null,
      amountPaise: 1000000,
      rateOverride: false,
      verifiedQty: '0.000',
      pendingQty: '0.000',
      billedQty: '0.000',
      reportedQty: '0.000',
      unbilledQty: '0.000',
      verifiedValuePaise: 0,
      exceeds: false,
    },
  ],
  milestones: [],
  measurements: [],
  raBills: [],
  attachments: [],
  history: [],
});
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 'wo-form-original', refreshToken: 'wo-form-refresh' });
  actor = owner;
  saved = makeOrder();
  posts = [];
  readStatus = 200;
  masterStatus = 200;
  saveMode = 'ok';
  const save = async (request: Request) => {
    const body = await request.json();
    posts.push({ method: request.method, body, headers: request.headers });
    if (saveMode === 'conflict')
      return HttpResponse.json(
        { code: 'WO_CHANGED', message: 'This work order changed. Check its current scope, rates and terms before continuing.' },
        { status: 409 },
      );
    if (saveMode === 'lost-before') return HttpResponse.error();
    saved = {
      ...saved,
      ...body,
      updatedAt: r2,
      items: body.items.map((row: any, i: number) => ({
        ...saved.items[i],
        ...row,
        description: row.description ?? card.items.find((item) => item.id === row.rateItemId)?.description,
        qty: Number(row.qty).toFixed(3),
      })),
      milestones: body.milestones ?? saved.milestones,
    };
    if (saveMode === 'lost-after') return HttpResponse.error();
    return HttpResponse.json(saved, { status: request.method === 'POST' ? 201 : 200 });
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)),
    http.get('/api/contractors', () =>
      masterStatus === 200
        ? HttpResponse.json([contractor])
        : HttpResponse.json({ code: 'UNAVAILABLE', message: 'Contractor context interrupted' }, { status: masterStatus }),
    ),
    http.get('/api/rate-cards', () => HttpResponse.json([card])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/work-orders/' + woId, () =>
      readStatus === 200
        ? HttpResponse.json(saved)
        : HttpResponse.json({ code: 'UNAVAILABLE', message: 'Saved order check interrupted' }, { status: readStatus }),
    ),
    http.patch('/api/work-orders/' + woId, ({ request }) => save(request)),
    http.post('/api/work-orders', ({ request }) => save(request)),
  );
});
function mount(edit = true) {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, actor);
  const onSaved = vi.fn(),
    onCancel = vi.fn();
  const opening = structuredClone(saved);
  const props = { wo: edit ? opening : undefined, onSaved, onCancel };
  const view = render(
    <QueryClientProvider client={qc}>
      <WoForm {...props} />
    </QueryClientProvider>,
  );
  return {
    ...view,
    qc,
    onSaved,
    onCancel,
    refresh: (wo: WoDetail, currentWo?: WoDetail) =>
      view.rerender(
        <QueryClientProvider client={qc}>
          <WoForm {...props} wo={wo} currentWo={currentWo} />
        </QueryClientProvider>,
      ),
  };
}
const ready = () => screen.findByLabelText('Title');
async function changeTitle() {
  await ready();
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My retained title' } });
}
async function check() {
  const button = await screen.findByRole('button', { name: 'Check saved work order' });
  await waitFor(() => expect(button.matches(':disabled')).toBe(false));
  await userEvent.click(button);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check saved work order' }).matches(':disabled')).toBe(false));
}
it('sends the captured opening revision and operator on an existing draft save', async () => {
  const v = mount();
  await changeTitle();
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledTimes(1));
  expect(posts).toHaveLength(1);
  expect(posts[0]!.headers.get('if-match')).toBe(JSON.stringify(r1));
  expect(posts[0]!.headers.get('x-expected-operator-id')).toBe(owner.id);
  expect(posts[0]!.body.title).toBe('My retained title');
});
it('does not advance the captured revision or overwrite edited fields when props refresh', async () => {
  const v = mount();
  await changeTitle();
  const newer = { ...saved, title: 'New saved title', updatedAt: r2 };
  v.refresh(newer, newer);
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true);
  await screen.findByRole('button', { name: 'Check saved work order' });
  expect(posts).toEqual([]);
});
it('keeps a changed local title while adopting an untouched newer scope quantity only after explicit review', async () => {
  const v = mount();
  await changeTitle();
  saved = { ...saved, updatedAt: r2, terms: 'New saved terms', items: [{ ...saved.items[0]!, qty: '120.000' }] };
  saveMode = 'conflict';
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByRole('button', { name: 'Check saved work order' });
  await check();
  await screen.findByRole('region', { name: 'Compare saved work order' });
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  await userEvent.click(screen.getByRole('checkbox', { name: 'Keep my changes to Title' }));
  saveMode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Continue with reviewed changes' }));
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  await waitFor(() => expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '120'));
  expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'New saved terms');
  expect(posts).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledTimes(1));
  expect(posts).toHaveLength(2);
  expect(posts[1]!.headers.get('if-match')).toBe(JSON.stringify(r2));
  expect(posts[1]!.body.items[0].qty).toBe('120');
});
it('shows a still newer saved version instead of adopting an out-of-date comparison', async () => {
  mount();
  await changeTitle();
  saved = { ...saved, updatedAt: r2, title: 'Saved revision two' };
  saveMode = 'conflict';
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await check();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Keep my changes to Title' }));
  saved = { ...saved, updatedAt: r3, title: 'Saved revision three', terms: 'Third saved terms' };
  await userEvent.click(screen.getByRole('button', { name: 'Continue with reviewed changes' }));
  await screen.findByText(/Saved: Saved revision three/);
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true);
  expect(posts).toHaveLength(1);
});
it('keeps form work after a background contractor read fails instead of remounting the editor', async () => {
  const v = mount();
  await changeTitle();
  fireEvent.change(screen.getByLabelText('Terms'), { target: { value: 'Original terms Local negotiation' } });
  masterStatus = 503;
  await act(async () => {
    await v.qc.refetchQueries({ queryKey: ['contractors'] });
  });
  await screen.findByText('Contractor context interrupted');
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'Original terms Local negotiation');
  expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true);
  masterStatus = 200;
  await act(async () => {
    await v.qc.refetchQueries({ queryKey: ['contractors'] });
  });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(false));
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
});
it('blocks a silent operator switch before sending the draft and keeps fields private until the original actor checks', async () => {
  const v = mount();
  await changeTitle();
  actor = user('manager');
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
  expect(posts).toEqual([]);
  actor = owner;
  act(() => v.qc.setQueryData(ME_KEY, owner));
  await check();
  expect(await screen.findByLabelText('Title')).toHaveProperty('value', 'My retained title');
  expect(posts).toEqual([]);
});
it('blocks duplicate synchronous submits and freezes editing until the save settles', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.patch('/api/work-orders/' + woId, async ({ request }) => {
      posts.push({ method: request.method, body: await request.json(), headers: request.headers });
      await held;
      return HttpResponse.json({ ...saved, ...posts[0]!.body, items: saved.items, updatedAt: r2 });
    }),
  );
  const v = mount();
  await changeTitle();
  const form = screen.getByLabelText('Title').closest('form')!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(screen.getByLabelText('Title').matches(':disabled')).toBe(true);
  release();
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledTimes(1));
});
it('sends only the opening operator guard when creating a new order', async () => {
  const v = mount(false);
  await ready();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Contractor' }), contractorId);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Site' }), PROJECT.id);
  await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), rateId);
  await userEvent.type(screen.getByLabelText('Line 1 quantity'), '100');
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Fictional new guarded work' } });
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledTimes(1));
  expect(posts[0]!.headers.get('x-expected-operator-id')).toBe(owner.id);
  expect(posts[0]!.headers.get('if-match')).toBeNull();
});
it('confirms a lost successful edit by exact saved values without issuing another PATCH', async () => {
  const v = mount();
  await changeTitle();
  saveMode = 'lost-after';
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await check();
  await userEvent.click(await screen.findByRole('button', { name: 'Use saved work order' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledTimes(1));
  expect(posts).toHaveLength(1);
});
it('holds an uncertain new creation for register review instead of offering a blind duplicate', async () => {
  mount(false);
  await ready();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Contractor' }), contractorId);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Site' }), PROJECT.id);
  await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), rateId);
  await userEvent.type(screen.getByLabelText('Line 1 quantity'), '100');
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Fictional uncertain creation' } });
  saveMode = 'lost-after';
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByText('Creation needs confirmation');
  expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true);
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Fictional uncertain creation');
  expect(screen.getByRole('link', { name: 'Review work orders' })).toBeTruthy();
  expect(posts).toHaveLength(1);
});
it('retains local fields through a failed comparison read and never adopts a submitted saved order', async () => {
  mount();
  await changeTitle();
  saveMode = 'conflict';
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  readStatus = 503;
  await check();
  await screen.findByText('Saved order check interrupted');
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  readStatus = 200;
  saved = { ...saved, status: 'submitted', updatedAt: r2 };
  await check();
  await screen.findByText('Current saved status: submitted');
  expect(screen.queryByRole('button', { name: 'Continue with reviewed changes' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true);
  expect(posts).toHaveLength(1);
});

it('never publishes an older same-ID account reply over a newer permission loss', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  server.use(
    http.get('/api/me', async () => {
      reads++;
      const original = { ...owner };
      await held;
      return HttpResponse.json(original);
    }),
  );
  const v = mount();
  await changeTitle();
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(reads).toBe(1));
  actor = { ...owner, role: 'supervisor', projectIds: [] };
  act(() => v.qc.setQueryData(ME_KEY, actor));
  release();
  await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
  expect(v.qc.getQueryData(ME_KEY)).toMatchObject({ role: 'supervisor' });
  expect(posts).toEqual([]);
  expect(v.onSaved).not.toHaveBeenCalled();
});
it('holds a returned draft that does not contain the captured save intention', async () => {
  server.use(
    http.patch('/api/work-orders/' + woId, async ({ request }) => {
      posts.push({ method: request.method, body: await request.json(), headers: request.headers });
      return HttpResponse.json({ ...saved, updatedAt: r2, title: 'Different returned title' });
    }),
  );
  const v = mount();
  await changeTitle();
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByRole('button', { name: 'Check saved work order' });
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  expect(v.onSaved).not.toHaveBeenCalled();
  expect(posts).toHaveLength(1);
});
it('keeps a known access loss private through a later transient master error until an explicit successful check', async () => {
  const v = mount();
  await changeTitle();
  masterStatus = 403;
  await act(async () => {
    await v.qc.refetchQueries({ queryKey: ['contractors'] });
  });
  await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
  expect(document.body.textContent).not.toContain('10,000');
  masterStatus = 503;
  await act(async () => {
    await v.qc.refetchQueries({ queryKey: ['contractors'] });
  });
  expect(screen.queryByLabelText('Title')).toBeNull();
  masterStatus = 200;
  await check();
  expect(await screen.findByLabelText('Title')).toHaveProperty('value', 'My retained title');
  expect(posts).toEqual([]);
});
it('refuses an exact-ID check that returns another order while retaining local negotiation', async () => {
  mount();
  await changeTitle();
  saveMode = 'conflict';
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  saved = { ...saved, id: newId(), updatedAt: r2 };
  await check();
  await screen.findByText(/could not check the saved work order/);
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  expect(screen.queryByRole('button', { name: 'Continue with reviewed changes' })).toBeNull();
  expect(posts).toHaveLength(1);
});

it('checks identity on refocus and conceals local negotiation after another tab signs in as a different operator', async () => {
  const v = mount();
  await changeTitle();
  actor = user('manager');
  setTokens({ accessToken: 'other-tab-operator', refreshToken: 'other-tab-refresh' });
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
  expect(posts).toEqual([]);
  expect(v.onSaved).not.toHaveBeenCalled();
});

it.each([403, 404])('retains work order edits privately in the detail page through a %d denial and a later outage', async (status) => {
  server.use(
    http.get('/api/settings/:key', ({ params }) =>
      HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null }),
    ),
  );
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, actor);
  render(
    <QueryClientProvider client={qc}>
      <WoDetailPage id={woId} />
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Edit draft' }));
  await changeTitle();
  fireEvent.change(screen.getByLabelText('Terms'), { target: { value: 'Negotiated staged release' } });
  fireEvent.change(screen.getByLabelText('Line 1 quantity'), { target: { value: '155' } });
  fireEvent.change(screen.getByLabelText('Line 1 rate'), { target: { value: '250' } });
  for (readStatus of [status, 503]) {
    await act(async () => {
      await qc.refetchQueries({ queryKey: woKey(woId) });
    });
    await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
    expect(screen.queryByDisplayValue('Negotiated staged release')).toBeNull();
    expect(document.body.textContent).not.toContain('38,750');
    expect(screen.queryByRole('button', { name: 'Save draft' })?.matches(':enabled')).not.toBe(true);
    expect(screen.queryByLabelText('Line 1 quantity')).toBeNull();
    expect(screen.queryByLabelText('Line 1 rate')).toBeNull();
  }
  readStatus = 200;
  await check();
  await screen.findByRole('region', { name: 'Compare saved work order' });
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'My retained title');
  expect(screen.getByLabelText('Terms')).toHaveProperty('value', 'Negotiated staged release');
  expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '155');
  expect(Number((screen.getByLabelText('Line 1 rate') as HTMLInputElement).value)).toBe(250);
  expect(qc.getQueryState(woKey(woId))?.error).toBeNull();
  expect(posts).toEqual([]);
});
