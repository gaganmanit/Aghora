import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { newId, PROJECT, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnceOnPage } from '../../test-utils';
import { AssetDetailPage } from './AssetDetailPage';
import { docKey, type AssetDetail } from './types';

// Pass 7 (4.9): whatever state a test ends in, the screen says each thing once.
afterEach(() => expectEachMessageOnceOnPage());
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children }: { to: string; children: import('react').ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}));
const server = setupServer(),
  owner = user('owner'),
  holder = user('supervisor'),
  other = user('manager'),
  second = { id: newId(), code: 'P002', name: 'Fictional second site' },
  id = newId(),
  r1 = '2026-12-13T01:00:00.000Z',
  r2 = '2026-12-13T01:00:01.000Z';
let saved: AssetDetail,
  actor = owner,
  mode = 'ok',
  readStatus = 200,
  calls: Array<{ kind: string; headers: Headers; body: any }>;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'asset-action-fixture', refreshToken: 'r' });
  actor = owner;
  mode = 'ok';
  readStatus = 200;
  calls = [];
  saved = {
    id,
    tag: 'FICTIONAL-TOOL',
    name: 'Fictional retained tool',
    category: 'tool',
    itemId: null,
    makeModel: null,
    serialNo: null,
    qty: 2,
    originalQty: 2,
    capitalised: false,
    costInBooks: false,
    source: 'direct',
    acquiredOn: '2026-01-01',
    purchaseRef: null,
    projectId: PROJECT.id,
    projectCode: PROJECT.code,
    projectName: PROJECT.name,
    custodianType: 'user',
    custodianUserId: owner.id,
    custodianContractorId: null,
    custodianName: owner.name,
    condition: 'active',
    lastVerifiedOn: null,
    verificationDueOn: null,
    verificationDue: false,
    notes: null,
    createdBy: owner.id,
    createdAt: r1,
    updatedAt: r1,
    transferId: id,
    events: [],
    verifications: [],
    writeoffs: [],
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)),
    http.get('/api/assets/' + id, () =>
      readStatus === 200
        ? HttpResponse.json(saved)
        : HttpResponse.json({ code: 'READ_LOST', message: 'Asset read interrupted' }, { status: readStatus }),
    ),
    http.get('/api/site/sites', () => HttpResponse.json([PROJECT, second])),
    http.get('/api/site/people', () => HttpResponse.json([owner, holder, other])),
    http.get('/api/contractors', () => HttpResponse.json([])),
    http.post('/api/assets/' + id + '/:kind', async ({ request, params }) => {
      const body = (await request.json()) as any;
      calls.push({ kind: String(params.kind), headers: request.headers, body });
      if (mode === 'stale') return HttpResponse.json({ code: 'ASSET_CHANGED', message: 'Asset changed' }, { status: 409 });
      if (mode === 'actor') return HttpResponse.json({ code: 'ASSET_OPERATOR_CHANGED', message: 'Operator changed' }, { status: 409 });
      saved = {
        ...saved,
        updatedAt: r2,
        ...(params.kind === 'condition'
          ? { condition: body.condition }
          : params.kind === 'custody'
            ? { custodianUserId: body.custodianUserId, custodianName: holder.name }
            : { projectId: body.toProjectId }),
      };
      return mode === 'lost' ? HttpResponse.error() : HttpResponse.json(saved);
    }),
  );
});
function mount() {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, owner);
  render(
    <QueryClientProvider client={qc}>
      <AssetDetailPage id={id} />
    </QueryClientProvider>,
  );
  return qc;
}
async function open(kind = 'condition') {
  await userEvent.click(await screen.findByRole('button', { name: 'More' }));
  await userEvent.click(
    await screen.findByRole('menuitem', {
      name: kind === 'condition' ? 'Report condition' : kind === 'custody' ? 'Change holder' : 'Move to another site',
    }),
  );
  if (kind === 'condition')
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Retained fictional repair note' } });
  else {
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Retained fictional handover note' } });
    if (kind === 'transfer') {
      await waitFor(() =>
        expect(
          Array.from((screen.getByLabelText('To site') as HTMLSelectElement).options).some((option) => option.value === second.id),
        ).toBe(true),
      );
      await userEvent.selectOptions(screen.getByLabelText('To site'), second.id);
    }
    await waitFor(() =>
      expect(Array.from((screen.getByLabelText('Person') as HTMLSelectElement).options).some((option) => option.value === holder.id)).toBe(
        true,
      ),
    );
    await userEvent.selectOptions(screen.getByLabelText('Person'), holder.id);
  }
}
async function inspect() {
  await userEvent.click(await screen.findByRole('button', { name: 'Check current asset' }));
  await screen.findByRole('region', { name: 'Current asset state' });
}
it.each(['condition', 'custody', 'transfer'])('pins the original version and actor on %s actions', async (kind) => {
  mount();
  await open(kind);
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: kind === 'transfer' ? 'Move' : 'Save' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.headers.get('if-match')).toBe(JSON.stringify(r1));
  expect(calls[0]!.headers.get('x-expected-operator-id')).toBe(owner.id);
});
it('retains a repair note through refetch and explicitly reviews the new asset state before writing', async () => {
  const qc = mount();
  await open();
  saved = { ...saved, updatedAt: r2, projectId: second.id, projectCode: second.code, projectName: second.name };
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('asset', id) });
  });
  expect(screen.getByLabelText('What happened')).toHaveProperty('value', 'Retained fictional repair note');
  await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }).matches(':disabled')).toBe(true));
  await inspect();
  await userEvent.click(screen.getByRole('button', { name: 'Review this state' }));
  expect(calls).toEqual([]);
  await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }).matches(':disabled')).toBe(false));
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.headers.get('if-match')).toBe(JSON.stringify(r2));
  expect(calls[0]!.body.note).toBe('Retained fictional repair note');
});
it('holds a stale write for deliberate checking without retrying or dropping the note', async () => {
  mount();
  await open();
  mode = 'stale';
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Check current asset' });
  expect(screen.getByLabelText('What happened')).toHaveProperty('value', 'Retained fictional repair note');
  expect(calls).toHaveLength(1);
  await inspect();
  expect(calls).toHaveLength(1);
});
it('keeps a denied asset and local note private through a later transient failure and recovers deliberately', async () => {
  const qc = mount();
  await open();
  readStatus = 403;
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('asset', id) });
  });
  await waitFor(() => expect(screen.queryByLabelText('What happened')).toBeNull());
  expect(screen.queryByText('Fictional retained tool')).toBeNull();
  readStatus = 503;
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('asset', id) });
  });
  expect(screen.queryByLabelText('What happened')).toBeNull();
  readStatus = 200;
  await inspect();
  expect(await screen.findByLabelText('What happened')).toHaveProperty('value', 'Retained fictional repair note');
  expect(calls).toEqual([]);
});
it('conceals the observation after a changed actor is discovered on focus', async () => {
  mount();
  await open();
  actor = other;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(screen.queryByLabelText('What happened')).toBeNull());
  expect(calls).toEqual([]);
});
it('does not blindly repeat an unconfirmed holder change that already succeeded', async () => {
  mount();
  await open('custody');
  mode = 'lost';
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
  await inspect();
  await userEvent.click(screen.getByRole('button', { name: 'Review this state' }));
  await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }).matches(':disabled')).toBe(true));
  expect(calls).toHaveLength(1);
  expect(screen.getByLabelText('Note (optional)')).toHaveProperty('value', 'Retained fictional handover note');
});

it('blocks synchronous repeated saves while the identity preflight is in flight', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const qc = mount();
  await open();
  server.use(
    http.get('/api/me', async () => {
      await held;
      return HttpResponse.json(actor);
    }),
  );
  const button = within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' });
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  await waitFor(() => expect(screen.getByLabelText('What happened').matches(':disabled')).toBe(true));
  release();
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(qc.getQueryData(ME_KEY)).toMatchObject({ id: owner.id });
});
it('rechecks the source again before adopting a reviewed state', async () => {
  const qc = mount();
  await open();
  saved = { ...saved, updatedAt: r2, custodianName: 'Fictional new holder' };
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('asset', id) });
  });
  await inspect();
  saved = { ...saved, updatedAt: '2026-12-13T01:00:02.000Z', custodianName: 'Fictional latest holder' };
  await userEvent.click(screen.getByRole('button', { name: 'Review this state' }));
  await screen.findByText('Holder: Fictional latest holder');
  expect(screen.getByLabelText('What happened')).toHaveProperty('value', 'Retained fictional repair note');
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }).matches(':disabled')).toBe(true);
  expect(calls).toEqual([]);
});
it('recovers a denied read-only asset only by an explicit original-account access check', async () => {
  const qc = mount();
  await screen.findByText('Fictional retained tool');
  readStatus = 403;
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('asset', id) });
  });
  await waitFor(() => expect(screen.queryByText('Fictional retained tool')).toBeNull());
  readStatus = 200;
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('asset', id) });
  });
  expect(screen.queryByText('Fictional retained tool')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull();
  await userEvent.click(await screen.findByRole('button', { name: 'Check asset access' }));
  await screen.findByText('Fictional retained tool');
  expect(screen.getByRole('button', { name: 'Check in' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'More' }));
  expect(await screen.findByRole('menuitem', { name: 'Write off' })).toBeTruthy();
  expect(calls).toEqual([]);
});
it('keeps the asset hidden for a different actor and permits an explicit return to the opening actor', async () => {
  const qc = mount();
  await screen.findByText('Fictional retained tool');
  actor = other;
  act(() => qc.setQueryData(ME_KEY, other));
  await waitFor(() => expect(screen.queryByText('Fictional retained tool')).toBeNull());
  await userEvent.click(await screen.findByRole('button', { name: 'Check asset access' }));
  expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull();
  actor = owner;
  await userEvent.click(screen.getByRole('button', { name: 'Check asset access' }));
  await screen.findByText('Fictional retained tool');
  expect(qc.getQueryData(ME_KEY)).toMatchObject({ id: owner.id });
  expect(calls).toEqual([]);
});
it('does not publish an old same-ID authority reply over a newer downgrade during recovery', async () => {
  const qc = mount();
  await screen.findByText('Fictional retained tool');
  readStatus = 403;
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('asset', id) });
  });
  await screen.findByRole('button', { name: 'Check asset access' });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let checks = 0;
  server.use(
    http.get('/api/me', async () => {
      checks++;
      await held;
      return HttpResponse.json(owner);
    }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Check asset access' }));
  await waitFor(() => expect(checks).toBe(1));
  act(() => qc.setQueryData(ME_KEY, { ...owner, role: 'supervisor', projectIds: [] }));
  readStatus = 200;
  release();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check asset access' }).matches(':disabled')).toBe(false));
  expect(screen.queryByText('Fictional retained tool')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull();
  expect(qc.getQueryData(ME_KEY)).toMatchObject({ role: 'supervisor' });
  expect(calls).toEqual([]);
});
it('keeps write-off actions concealed when the exact asset access check fails transiently', async () => {
  const qc = mount();
  await screen.findByText('Fictional retained tool');
  readStatus = 403;
  await act(async () => {
    await qc.refetchQueries({ queryKey: docKey('asset', id) });
  });
  await screen.findByRole('button', { name: 'Check asset access' });
  readStatus = 503;
  await userEvent.click(screen.getByRole('button', { name: 'Check asset access' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check asset access' }).matches(':disabled')).toBe(false));
  expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull();
  expect(calls).toEqual([]);
});
