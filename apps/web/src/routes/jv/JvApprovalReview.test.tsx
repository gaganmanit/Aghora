import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { newId, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { JvApprovalPage } from './JvApprovalPage';
import { jvApprovalKey, type JvApprovalDetail } from './types';
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children }: { to: string; children: import('react').ReactNode }) => <a href={to}>{children}</a>,
}));
const server = setupServer(),
  owner = user('owner'),
  creator = user('manager'),
  id = newId(),
  r1 = '2026-12-13T01:00:00.000Z',
  r2 = '2026-12-13T01:00:01.000Z';
let saved: JvApprovalDetail,
  actor = owner,
  readStatus = 200,
  mode = 'ok',
  calls: Array<{ headers: Headers; body: any; method: string }>;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  actor = owner;
  readStatus = 200;
  mode = 'ok';
  calls = [];
  saved = {
    id,
    agreementId: newId(),
    kind: 'rera',
    label: 'Fictional RERA approval',
    authorityStatus: 'granted',
    authority: 'Original authority',
    refNo: 'Original reference',
    appliedOn: null,
    grantedOn: null,
    validUntil: null,
    notes: null,
    status: 'draft',
    docNo: null,
    updatedAt: r1,
    fileCount: 0,
    daysLeft: null,
    expired: false,
    expiring: false,
    createdBy: creator.id,
    createdByRole: 'manager',
    createdByName: creator.name,
    createdAt: r1,
    agreement: { id: newId(), code: 'JV-FICTION', name: 'Fictional parcel' },
    attachments: [],
    history: [],
  };
  const mutate = async (request: Request) => {
    calls.push({ headers: request.headers, body: await request.json(), method: request.method });
    if (mode === 'stale') return HttpResponse.json({ code: 'JV_APPROVAL_CHANGED', message: 'Approval changed' }, { status: 409 });
    if (mode === 'actor') return HttpResponse.json({ code: 'JV_OPERATOR_CHANGED', message: 'Operator changed' }, { status: 409 });
    saved = { ...saved, ...calls.at(-1)!.body, updatedAt: r2 };
    return HttpResponse.json(saved);
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)),
    http.get('/api/jv/approvals/' + id, () =>
      readStatus === 200
        ? HttpResponse.json(saved)
        : HttpResponse.json({ code: 'FORBIDDEN', message: 'Read unavailable' }, { status: readStatus }),
    ),
    http.get('/api/settings/:key', () => HttpResponse.json({ value: true })),
    http.patch('/api/jv/approvals/' + id, ({ request }) => mutate(request)),
    http.post('/api/jv/approvals/' + id + '/:action', ({ request }) => mutate(request)),
  );
});
function mount(qc = testQueryClient()) {
  qc.setQueryData(ME_KEY, owner);
  render(
    <QueryClientProvider client={qc}>
      <JvApprovalPage id={id} />
    </QueryClientProvider>,
  );
  return qc;
}
async function edit() {
  await screen.findByLabelText('Reference / order no.');
  fireEvent.change(screen.getByLabelText('Reference / order no.'), { target: { value: 'My retained reference' } });
}
it('pins the opening revision and operator on an authority save', async () => {
  mount();
  await edit();
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.headers.get('if-match')).toBe(JSON.stringify(r1));
  expect(calls[0]!.headers.get('x-expected-operator-id')).toBe(owner.id);
});
it('retains edited reference after refetch and rebases only explicitly selected changes', async () => {
  const qc = mount();
  await edit();
  saved = { ...saved, authority: 'New saved authority', updatedAt: r2 };
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(screen.getByLabelText('Reference / order no.')).toHaveProperty('value', 'My retained reference');
  expect(screen.getByRole('button', { name: 'Save' }).matches(':disabled')).toBe(true);
  await userEvent.click(await screen.findByRole('button', { name: 'Review saved approval' }));
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Keep my change to Reference / order no.' }));
  await userEvent.click(screen.getByRole('button', { name: 'Continue with reviewed changes' }));
  await waitFor(() => expect(screen.getByLabelText('Authority')).toHaveProperty('value', 'New saved authority'));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.headers.get('if-match')).toBe(JSON.stringify(r2));
  expect(calls[0]!.body.refNo).toBe('My retained reference');
});
it('pins sign-off decisions and closes old decision UI when evidence changes', async () => {
  saved = { ...saved, status: 'submitted' };
  const qc = mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Reject' }));
  await screen.findByRole('dialog', { name: 'Reject document' });
  saved = { ...saved, updatedAt: r2 };
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  await userEvent.click(await screen.findByRole('button', { name: 'Sign off' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.headers.get('if-match')).toBe(JSON.stringify(r2));
  expect(calls[0]!.headers.get('x-expected-operator-id')).toBe(owner.id);
});
it('keeps a dirty draft mounted after transient refetch failure and a later submitted status', async () => {
  const qc = mount();
  await edit();
  readStatus = 503;
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(screen.getByLabelText('Reference / order no.')).toHaveProperty('value', 'My retained reference');
  readStatus = 200;
  saved = { ...saved, status: 'submitted', updatedAt: r2 };
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(screen.getByLabelText('Reference / order no.')).toHaveProperty('value', 'My retained reference');
  expect(screen.getByRole('button', { name: 'Save' }).matches(':disabled')).toBe(true);
  expect(calls).toEqual([]);
});
it('refreshes stale writes without dropping local entries', async () => {
  mount();
  await edit();
  mode = 'stale';
  saved = { ...saved, updatedAt: r2 };
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Review saved approval' });
  expect(screen.getByLabelText('Reference / order no.')).toHaveProperty('value', 'My retained reference');
  expect(calls).toHaveLength(1);
  // Pass 7, 2.9: the "Saved approval changed" note explains the refusal; no banner repeats it.
  expect(screen.queryByText('Approval changed')).toBeNull();
  expectEachMessageOnce(document.body);
});
it('conceals a definitive read loss through later transient failures without losing private edits', async () => {
  const qc = mount();
  await edit();
  readStatus = 403;
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(screen.queryByLabelText('Reference / order no.')).toBeNull();
  readStatus = 503;
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(screen.queryByLabelText('Reference / order no.')).toBeNull();
  readStatus = 200;
  await userEvent.click(screen.getByRole('button', { name: 'Check saved approval' }));
  expect(await screen.findByLabelText('Reference / order no.')).toHaveProperty('value', 'My retained reference');
});

it('conceals local entries after an operator rejection and recovers them only on an explicit successful check', async () => {
  mount();
  await edit();
  mode = 'actor';
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Check saved approval' });
  expect(screen.queryByLabelText('Reference / order no.')).toBeNull();
  mode = 'ok';
  await userEvent.click(screen.getByRole('button', { name: 'Check saved approval' }));
  expect(await screen.findByLabelText('Reference / order no.')).toHaveProperty('value', 'My retained reference');
  expect(calls).toHaveLength(1);
});
it('retains local edits and closes a decision after papers change without a changed timestamp', async () => {
  const qc = mount();
  await edit();
  saved = {
    ...saved,
    attachments: [{ id: newId(), filename: 'new-proof.pdf', mime: 'application/pdf', size: 100, uploadedBy: creator.id, at: r2 }],
    fileCount: 1,
  };
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(screen.getByLabelText('Reference / order no.')).toHaveProperty('value', 'My retained reference');
  expect(screen.getByRole('button', { name: 'Save' }).matches(':disabled')).toBe(true);
  expect(calls).toEqual([]);
});
it('does not act as an operator that changed while the saved draft was open', async () => {
  mount();
  await edit();
  actor = user('manager');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Check saved approval' });
  expect(screen.queryByLabelText('Reference / order no.')).toBeNull();
  expect(calls).toEqual([]);
});
it('continues to show a read-only approval to an accountant', async () => {
  actor = user('accountant');
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, actor);
  render(
    <QueryClientProvider client={qc}>
      <JvApprovalPage id={id} />
    </QueryClientProvider>,
  );
  await screen.findByText('Original reference');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});
it.each(['submitted', 'posted'] as const)('opens an editable authority draft after %s is rejected or revoked', async (status) => {
  saved = { ...saved, status };
  const qc = mount();
  await screen.findByText('Original reference');
  saved = { ...saved, status: 'draft', updatedAt: r2 };
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(await screen.findByLabelText('Reference / order no.')).toHaveProperty('value', 'Original reference');
  fireEvent.change(screen.getByLabelText('Reference / order no.'), { target: { value: 'Renewed authority reference' } });
  readStatus = 503;
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(screen.getByLabelText('Reference / order no.')).toHaveProperty('value', 'Renewed authority reference');
  expect(calls).toEqual([]);
});

it('keeps private edits concealed after a same-account role downgrade until a successful explicit check', async () => {
  const qc = mount();
  await edit();
  act(() => qc.setQueryData(ME_KEY, { ...owner, role: 'supervisor' }));
  await waitFor(() => expect(screen.queryByLabelText('Reference / order no.')).toBeNull());
  expect(screen.queryByText('Fictional RERA approval')).toBeNull();
  expect(screen.queryByText('Original authority')).toBeNull();
  actor = { ...owner, role: 'supervisor' };
  readStatus = 503;
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  actor = owner;
  act(() => qc.setQueryData(ME_KEY, owner));
  expect(screen.queryByLabelText('Reference / order no.')).toBeNull();
  readStatus = 200;
  await userEvent.click(screen.getByRole('button', { name: 'Check saved approval' }));
  expect(await screen.findByLabelText('Reference / order no.')).toHaveProperty('value', 'My retained reference');
  expect(calls).toEqual([]);
});

it('shows the verified evidence and actions when another office user advances a clean draft', async () => {
  const qc = mount();
  await screen.findByLabelText('Reference / order no.');
  saved = { ...saved, refNo: 'Updated reference', status: 'verified', updatedAt: r2 };
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  await screen.findByText('Updated reference');
  expect(screen.queryByLabelText('Reference / order no.')).toBeNull();
  expect(await screen.findByRole('button', { name: 'Final sign-off' })).toBeTruthy();
  expect(calls).toEqual([]);
});

it('allows deliberate dismissal of an older local draft after viewing current signed-off details', async () => {
  const qc = mount();
  await edit();
  saved = { ...saved, refNo: 'Registered reference', status: 'posted', updatedAt: r2 };
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Review saved approval' }));
  await screen.findByRole('region', { name: 'Compare saved approval' });
  expect(screen.queryByRole('button', { name: 'Revoke sign-off' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Discard my edits and view saved approval' }));
  await screen.findByText('Registered reference');
  expect(screen.queryByLabelText('Reference / order no.')).toBeNull();
  expect(await screen.findByRole('button', { name: 'Revoke sign-off' })).toBeTruthy();
  expect(calls).toEqual([]);
});

it('does not display prior approval details when a new visit cannot verify the cached record', async () => {
  const qc = testQueryClient();
  qc.setDefaultOptions({ queries: { retry: false, staleTime: Infinity } });
  qc.setQueryData(jvApprovalKey(id), { ...saved, refNo: 'Prior visit reference' });
  readStatus = 503;
  mount(qc);
  expect(screen.queryByDisplayValue('Prior visit reference')).toBeNull();
  await waitFor(() => expect(qc.getQueryState(jvApprovalKey(id))?.status).toBe('error'));
  expect(screen.queryByDisplayValue('Prior visit reference')).toBeNull();
  expect(screen.queryByText('Fictional RERA approval')).toBeNull();
  readStatus = 200;
  await act(async () => {
    await qc.refetchQueries({ queryKey: jvApprovalKey(id) });
  });
  expect(await screen.findByLabelText('Reference / order no.')).toHaveProperty('value', saved.refNo);
});

it('keeps a stale sign-off refusal visible until the revised evidence has been reviewed', async () => {
  saved = { ...saved, status: 'verified' };
  mount();
  const approve = await screen.findByRole('button', { name: 'Final sign-off' });
  mode = 'stale';
  saved = { ...saved, refNo: 'Replacement evidence', updatedAt: r2 };
  await userEvent.click(approve);
  await screen.findByText('Replacement evidence');
  expect(screen.queryByRole('button', { name: 'Final sign-off' })).toBeNull();
  const review = await screen.findByRole('button', { name: 'Continue after review' });
  expect(screen.getByText('Approval changed')).toBeTruthy();
  expect(calls).toHaveLength(1);
  expectEachMessageOnce(document.body);
  await userEvent.click(review);
  expect(calls).toHaveLength(1);
  mode = 'ok';
  await userEvent.click(await screen.findByRole('button', { name: 'Final sign-off' }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]!.headers.get('if-match')).toBe(JSON.stringify(r2));
});
