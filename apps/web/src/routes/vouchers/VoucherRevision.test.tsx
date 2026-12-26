import { CONFLICT_MESSAGES } from '@aghora/shared';
import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { ACCOUNTS, newId, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { VoucherForm } from './VoucherForm';
import { VoucherDetailPage } from './VoucherDetailPage';
import type { VoucherDetail } from './types';
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children }: { to: string; children: import('react').ReactNode }) => <a href={to}>{children}</a>,
}));
const server = setupServer(),
  operator = user('accountant'),
  other = user('accountant'),
  id = newId(),
  r1 = '2026-12-13T01:00:00.000Z',
  r2 = '2026-12-13T01:00:01.000Z',
  supplier = { ...PARTIES.vendor, id: newId(), name: 'Fictional corrected supplier' };
let actor = operator,
  saved: VoucherDetail,
  mode = 'ok',
  readStatus = 200,
  masterStatus = 200,
  calls: Array<{ headers: Headers; body: any }>;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'voucher-fixture', refreshToken: 'r' });
  actor = operator;
  mode = 'ok';
  readStatus = 200;
  masterStatus = 200;
  calls = [];
  saved = {
    id,
    type: 'payment',
    date: '2026-12-13',
    narration: 'Original payment',
    projectId: null,
    status: 'draft',
    docNo: null,
    journalEntryId: null,
    createdBy: operator.id,
    createdByName: operator.name,
    createdByRole: 'accountant',
    createdAt: r1,
    updatedAt: r1,
    amountPaise: 100000,
    lines: [
      {
        accountId: ACCOUNTS.creditors.id,
        partyId: PARTIES.vendor.id,
        projectId: null,
        debitPaise: 100000,
        creditPaise: 0,
        narration: null,
      },
      { accountId: ACCOUNTS.cash.id, partyId: null, projectId: null, debitPaise: 0, creditPaise: 100000, narration: null },
    ],
    attachments: [],
    history: [],
  };
  server.use(
    http.get('/api/settings/:key', () => HttpResponse.json({ value: true })),
    http.get('/api/me', () => HttpResponse.json(actor)),
    http.get('/api/accounts', () =>
      masterStatus === 200
        ? HttpResponse.json(Object.values(ACCOUNTS))
        : HttpResponse.json({ code: 'READ_FAILED', message: 'Accounts unavailable' }, { status: masterStatus }),
    ),
    http.get('/api/parties', () => HttpResponse.json([...Object.values(PARTIES), supplier])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/vouchers/' + id, () =>
      readStatus === 200
        ? HttpResponse.json(saved)
        : HttpResponse.json({ code: 'READ_FAILED', message: 'Saved voucher unavailable' }, { status: readStatus }),
    ),
    http.patch('/api/vouchers/' + id, async ({ request }) => {
      calls.push({ headers: request.headers, body: await request.json() });
      if (mode !== 'ok')
        return HttpResponse.json(
          { code: mode === 'actor' ? 'VOUCHER_OPERATOR_CHANGED' : 'VOUCHER_CHANGED', message: mode === 'actor' ? CONFLICT_MESSAGES.VOUCHER_OPERATOR_CHANGED : CONFLICT_MESSAGES.VOUCHER_CHANGED },
          { status: 409 },
        );
      saved = { ...saved, ...calls.at(-1)!.body, updatedAt: r2 };
      return HttpResponse.json(saved);
    }),
  );
});
function mount() {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, operator);
  const onSaved = vi.fn(),
    opening = structuredClone(saved);
  const v = render(
    <QueryClientProvider client={qc}>
      <VoucherForm type={opening.type} voucher={opening} onSaved={onSaved} />
    </QueryClientProvider>,
  );
  return {
    qc,
    onSaved,
    refresh: () =>
      v.rerender(
        <QueryClientProvider client={qc}>
          <VoucherForm type={opening.type} voucher={saved} onSaved={onSaved} />
        </QueryClientProvider>,
      ),
  };
}
async function edit() {
  await screen.findByLabelText('Narration');
  fireEvent.change(screen.getByLabelText('Narration'), { target: { value: 'My unsent narration' } });
}
async function check() {
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved voucher' }));
  await screen.findByRole('region', { name: 'Compare saved voucher' });
}
function correct() {
  saved = {
    ...saved,
    updatedAt: r2,
    amountPaise: 250000,
    narration: 'Remote correction',
    lines: saved.lines.map((line, i) => ({
      ...line,
      partyId: i === 0 ? supplier.id : null,
      debitPaise: i === 0 ? 250000 : 0,
      creditPaise: i === 1 ? 250000 : 0,
    })),
  };
}
it('sends opening revision and operator for an existing draft', async () => {
  const v = mount();
  await edit();
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledOnce());
  expect(calls[0]!.headers.get('if-match')).toBe(JSON.stringify(r1));
  expect(calls[0]!.headers.get('x-expected-operator-id')).toBe(operator.id);
});
it('keeps opening supplier and narration private work when props refresh and carries only narration after explicit review', async () => {
  const v = mount();
  await edit();
  correct();
  v.refresh();
  expect(screen.getByLabelText('Narration')).toHaveProperty('value', 'My unsent narration');
  expect(screen.getByLabelText('Party')).toHaveProperty('value', PARTIES.vendor.id);
  expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true);
  await check();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Keep my unsent narration' }));
  await userEvent.click(screen.getByRole('button', { name: 'Continue with reviewed changes' }));
  await waitFor(() => expect(screen.getByLabelText('Party')).toHaveProperty('value', supplier.id));
  expect(screen.getByLabelText('Narration')).toHaveProperty('value', 'My unsent narration');
  expect(calls).toEqual([]);
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledOnce());
  expect(calls[0]!.headers.get('if-match')).toBe(JSON.stringify(r2));
  expect(calls[0]!.body.lines[0]).toMatchObject({ partyId: supplier.id, debitPaise: 250000 });
});
it('retains entries after stale PATCH without automatically retrying', async () => {
  mount();
  await edit();
  correct();
  mode = 'stale';
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByRole('button', { name: 'Check saved voucher' });
  expect(screen.getByLabelText('Narration')).toHaveProperty('value', 'My unsent narration');
  expect(calls).toHaveLength(1);
  expect(screen.queryAllByText(CONFLICT_MESSAGES.VOUCHER_CHANGED)).toHaveLength(1);
  expect(screen.getAllByText(/Your entries are/)).toHaveLength(1);
  expectEachMessageOnce(document.body);
  await check();
  expect(screen.queryAllByText(CONFLICT_MESSAGES.VOUCHER_CHANGED)).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Check saved voucher' })).toBeNull();
  expect(calls).toHaveLength(1);
});
it('conceals edits on wrong account and restores them only after an authorised explicit check', async () => {
  mount();
  await edit();
  actor = other;
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(screen.queryByLabelText('Narration')).toBeNull());
  expect(screen.getAllByText(/Your entries are/)).toHaveLength(1);
  expectEachMessageOnce(document.body);
  expect(calls).toEqual([]);
  actor = operator;
  await check();
  expect(await screen.findByLabelText('Narration')).toHaveProperty('value', 'My unsent narration');
});
it('keeps form work through transient master reads but latches definitive denial', async () => {
  const v = mount();
  await edit();
  masterStatus = 503;
  await act(async () => {
    await v.qc.refetchQueries({ queryKey: ['accounts'] });
  });
  expect(screen.getByLabelText('Narration')).toHaveProperty('value', 'My unsent narration');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true));
  masterStatus = 403;
  await act(async () => {
    await v.qc.refetchQueries({ queryKey: ['accounts'] });
  });
  await waitFor(() => expect(screen.queryByLabelText('Narration')).toBeNull());
  masterStatus = 503;
  await act(async () => {
    await v.qc.refetchQueries({ queryKey: ['accounts'] });
  });
  expect(screen.queryByLabelText('Narration')).toBeNull();
  expect(calls).toEqual([]);
});
it.each(['contra', 'journal'] as const)('preserves narration without overwriting newer %s lines', async (type) => {
  saved = {
    ...saved,
    type,
    lines:
      type === 'contra'
        ? [{ ...saved.lines[0]!, accountId: ACCOUNTS.bank.id, partyId: null }, saved.lines[1]!]
        : [
            { ...saved.lines[0]!, accountId: ACCOUNTS.office.id, partyId: null },
            { ...saved.lines[1]!, accountId: ACCOUNTS.otherIncome.id },
          ],
  };
  const v = mount();
  await edit();
  saved = {
    ...saved,
    updatedAt: r2,
    amountPaise: 300000,
    lines: saved.lines.map((l) => ({ ...l, debitPaise: l.debitPaise ? 300000 : 0, creditPaise: l.creditPaise ? 300000 : 0 })),
  };
  v.refresh();
  await check();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Keep my unsent narration' }));
  await userEvent.click(screen.getByRole('button', { name: 'Continue with reviewed changes' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(false));
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledOnce());
  expect(calls[0]!.body.lines[0].debitPaise).toBe(300000);
  expect(calls[0]!.body.narration).toBe('My unsent narration');
  expect(calls[0]!.headers.get('if-match')).toBe(JSON.stringify(r2));
});

it('retains the actual open detail editor across failed reads and recovers private entries after access returns', async () => {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, operator);
  render(
    <QueryClientProvider client={qc}>
      <VoucherDetailPage id={id} />
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Edit draft' }));
  await edit();
  readStatus = 503;
  await act(async () => {
    await qc.refetchQueries({ queryKey: ['doc', 'voucher', id] });
  });
  expect(screen.getByLabelText('Narration')).toHaveProperty('value', 'My unsent narration');
  readStatus = 403;
  await act(async () => {
    await qc.refetchQueries({ queryKey: ['doc', 'voucher', id] });
  });
  await waitFor(() => expect(screen.queryByLabelText('Narration')).toBeNull());
  readStatus = 503;
  await act(async () => {
    await qc.refetchQueries({ queryKey: ['doc', 'voucher', id] });
  });
  expect(screen.queryByLabelText('Narration')).toBeNull();
  readStatus = 200;
  await check();
  expect(await screen.findByLabelText('Narration')).toHaveProperty('value', 'My unsent narration');
  expect(calls).toEqual([]);
});
it('checks a changed account on refocus and conceals privately held edits', async () => {
  mount();
  await edit();
  actor = other;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(screen.queryByLabelText('Narration')).toBeNull());
  expect(screen.getAllByText(/Your entries are/)).toHaveLength(1);
  expectEachMessageOnce(document.body);
  expect(calls).toEqual([]);
});
it.each(['payment', 'contra'] as const)(
  'retains the actual local %s amount when financial changes are explicitly selected',
  async (type) => {
    saved = {
      ...saved,
      type,
      lines: type === 'contra' ? [{ ...saved.lines[0]!, accountId: ACCOUNTS.bank.id, partyId: null }, saved.lines[1]!] : saved.lines,
    };
    const v = mount();
    await edit();
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '120' } });
    correct();
    if (type === 'contra') saved = { ...saved, lines: saved.lines.map((l) => ({ ...l, partyId: null })) };
    v.refresh();
    await check();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Keep my supplier, accounts and amounts' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Keep my unsent narration' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue with reviewed changes' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(false));
    expect(screen.getByLabelText(/^Amount/)).toHaveProperty('value', '120.00');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(v.onSaved).toHaveBeenCalledOnce());
    expect(calls[0]!.body.lines[0].debitPaise).toBe(12000);
  },
);

it('conceals the underlying detail as well as private fields after an operator rejection', async () => {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, operator);
  render(
    <QueryClientProvider client={qc}>
      <VoucherDetailPage id={id} />
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Edit draft' }));
  await edit();
  mode = 'actor';
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(screen.queryByLabelText('Narration')).toBeNull());
  expect(screen.queryByText('Original payment')).toBeNull();
  expect(calls).toHaveLength(1);
});
it('rechecks a comparison before adopting and presents a still newer correction without a write', async () => {
  const v = mount();
  await edit();
  correct();
  v.refresh();
  await check();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Keep my unsent narration' }));
  saved = { ...saved, updatedAt: '2026-12-13T01:00:02.000Z', narration: 'Still newer saved correction' };
  await userEvent.click(screen.getByRole('button', { name: 'Continue with reviewed changes' }));
  await screen.findByText('Saved narration: Still newer saved correction');
  expect(screen.getByLabelText('Narration')).toHaveProperty('value', 'My unsent narration');
  expect(screen.getByRole('checkbox', { name: 'Keep my unsent narration' })).toHaveProperty('checked', false);
  expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true);
  expect(calls).toEqual([]);
});
