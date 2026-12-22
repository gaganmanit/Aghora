import { QueryClientProvider, focusManager, type QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { StrictMode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { formatRupees } from '../../components/ui';
import { makeRouter } from '../../router';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { BANK_ACCOUNTS, BANK_LINES, BOOK_LINES, BRS } from '../streamd.fixtures';
import type { BankAccount, StatementLine } from './types';
const server = setupServer(), original = user('accountant'), bank = BANK_ACCOUNTS[0]!;
const second = { ...bank, id: newId(), code: '1122', name: 'Fictional other bank' };
const cancelled = { ...BANK_LINES[0], id: newId(), status: 'voucher_pending', voucherId: newId(), voucherStatus: 'cancelled', journalLineId: null, matchMethod: null, description: 'Fictional cancelled bank charge' } as StatementLine;
let actor = original, accounts: BankAccount[], line: StatementLine, writes: Array<{ path: string; body: Record<string, unknown> }>, failRead: number, lost: boolean, committed: boolean, reads: number;
let gate: Promise<void> | undefined, qc: QueryClient;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); focusManager.setFocused(undefined); });
beforeEach(() => {
  localStorage.clear(); setTokens({ accessToken: 'original-token', refreshToken: 'original-refresh' });
  actor = original; accounts = [bank, second]; line = { ...cancelled }; writes = []; failRead = 0; lost = false; committed = false; reads = 0; gate = undefined;
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)), http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })), http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/bank/accounts', () => HttpResponse.json(accounts)), http.get('/api/bank/reconciliation', () => HttpResponse.json(BRS)),
    http.get('/api/bank/lines', async ({ request }) => {
      reads++; if (gate) await gate;
      if (failRead) return HttpResponse.json({ code: 'UNAVAILABLE', message: 'Statement read interrupted' }, { status: failRead });
      return HttpResponse.json(new URL(request.url).searchParams.get('accountId') === bank.id ? [line] : []);
    }),
    http.get('/api/bank/book-lines', () => HttpResponse.json(BOOK_LINES)), http.get('/api/accounts', () => HttpResponse.json([])), http.get('/api/parties', () => HttpResponse.json([])),
    http.post('/api/bank/lines/:id/release-voucher', async ({ request, params }) => {
      const body = await request.json() as Record<string, unknown>; writes.push({ path: new URL(request.url).pathname, body });
      if (body.expectedOperatorId !== actor.id) return HttpResponse.json({ code: 'BANK_OPERATOR_CHANGED', message: 'The signed-in account changed' }, { status: 409 });
      expect(params.id).toBe(line.id); expect(body.voucherId).toBe(cancelled.voucherId);
      if (committed || !lost) { line = { ...line, status: 'unmatched', voucherId: null, voucherStatus: null }; }
      if (lost) return HttpResponse.json({ code: 'OFFLINE', message: 'Release response interrupted' }, { status: 503 });
      return HttpResponse.json({ ...line, accountId: bank.id });
    }),
    ...['match', 'unmatch', 'ignore', 'voucher'].map(action => http.post('/api/bank/lines/:id/' + action, async ({ request }) => {
      const body = await request.json() as Record<string, unknown>; writes.push({ path: new URL(request.url).pathname, body });
      return HttpResponse.json(action === 'voucher' ? { voucherId: newId() } : line);
    })),
    http.post('/api/bank/auto-match', async ({ request }) => { writes.push({ path: '/api/bank/auto-match', body: await request.json() as Record<string, unknown> }); return HttpResponse.json({ matched: 0, ambiguous: 0, remaining: 1 }); }),
  );
});
function mount(strict = false) {
  qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/bank-reco'] }));
  const app = <QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>;
  render(strict ? <StrictMode>{app}</StrictMode> : app);
}
async function openRelease(strict = false) {
  mount(strict); await userEvent.click((await screen.findAllByRole('button', { name: 'Release cancelled voucher' }))[0]!);
  const dialog = within(await screen.findByRole('dialog', { name: 'Release cancelled voucher' }));
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Release link' })).toHaveProperty('disabled', false));
  return dialog;
}
async function focus() { await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); }); }
const expected = () => ({ operatorId: original.id, accountId: bank.id, status: line.status, voucherId: line.voucherId, journalLineId: line.journalLineId });

it('releases only the cancelled pending link with the opening operator and refreshes it to unmatched', async () => {
  const dialog = await openRelease();
  await userEvent.click(dialog.getByRole('button', { name: 'Release link' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(writes).toEqual([{ path: '/api/bank/lines/' + cancelled.id + '/release-voucher', body: { voucherId: cancelled.voucherId, expectedOperatorId: original.id } }]);
  expect(screen.queryByRole('button', { name: 'Release cancelled voucher' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Voucher' }).length).toBeGreaterThan(0);
});
// main.tsx renders the app in StrictMode, so the dev build mounts, cleans up and mounts each
// screen again. The statement and the line check that started on the first mount must not be
// refused as a changed login: the same person is still signed in.
it('loads the statement and releases the link when React runs the mount effects twice', async () => {
  const dialog = await openRelease(true);
  expect(screen.queryByText(/login, site access or role changed/i)).toBeNull();
  await userEvent.click(dialog.getByRole('button', { name: 'Release link' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(writes).toEqual([{ path: '/api/bank/lines/' + cancelled.id + '/release-voucher', body: { voucherId: cancelled.voucherId, expectedOperatorId: original.id } }]);
});
it.each(['active', 'matched', 'manager'] as const)('never offers release for %s context', async mode => {
  if (mode === 'active') line.voucherStatus = 'draft';
  if (mode === 'matched') line.status = 'matched';
  if (mode === 'manager') actor = user('manager');
  mount(); if (mode === 'matched') await userEvent.click(await screen.findByRole('tab', { name: /^Matched/ })); await screen.findByText('Fictional cancelled bank charge');
  expect(screen.queryByRole('button', { name: 'Release cancelled voucher' })).toBeNull(); expect(writes).toEqual([]);
});
it('revalidates on focus and blocks a changed voucher before writing', async () => {
  const dialog = await openRelease(), before = reads; let release!: () => void;
  gate = new Promise<void>(resolve => { release = resolve; });
  await focus(); await waitFor(() => expect(reads).toBeGreaterThan(before));
  expect(dialog.getByRole('button', { name: 'Release link' })).toHaveProperty('disabled', true);
  line = { ...line, voucherId: newId(), voucherStatus: 'draft' }; gate = undefined; release();
  await dialog.findByText(/changed the match for this bank statement line/i);
  expect(dialog.getByRole('button', { name: 'Release link' })).toHaveProperty('disabled', true); expect(writes).toEqual([]);
});
it('does not release under switched tokens while cached identity still shows the opening operator', async () => {
  const dialog = await openRelease(); actor = user('accountant'); setTokens({ accessToken: 'changed-token', refreshToken: 'changed-refresh' });
  await userEvent.click(dialog.getByRole('button', { name: 'Release link' }));
  await dialog.findByText(/different login/i); expect(writes).toEqual([]);
});
it('conceals the source and prevents writes after a denied focus refresh, including later transient failure', async () => {
  const dialog = await openRelease(); failRead = 403; await focus();
  await dialog.findByText('Statement read interrupted');
  expect(dialog.queryByText('Fictional cancelled bank charge')).toBeNull();
  expect(dialog.getByRole('button', { name: 'Release link' })).toHaveProperty('disabled', true);
  failRead = 503; await userEvent.click(dialog.getByRole('button', { name: 'Check statement line' }));
  expect(dialog.queryByText('Fictional cancelled bank charge')).toBeNull(); expect(writes).toEqual([]);
});
it.each([false, true])('checks an unconfirmed release (committed=%s) without automatically repeating it', async saved => {
  const dialog = await openRelease(); lost = true; committed = saved;
  await userEvent.click(dialog.getByRole('button', { name: 'Release link' }));
  await dialog.findByText('Release not confirmed');
  expect(writes).toHaveLength(1); expect(dialog.getByRole('button', { name: 'Release link' })).toHaveProperty('disabled', true);
  lost = false; await userEvent.click(dialog.getByRole('button', { name: 'Check statement line' }));
  if (saved) {
    await dialog.findByText('Link is already released'); expect(dialog.getByRole('button', { name: 'Release link' })).toHaveProperty('disabled', true);
  } else {
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Release link' })).toHaveProperty('disabled', false));
    expect(writes).toHaveLength(1); await userEvent.click(dialog.getByRole('button', { name: 'Release link' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual(writes[0]!.body);
  }
});
it('pins expected line and actor for manual matching', async () => {
  line = { ...line, status: 'unmatched', voucherId: null, voucherStatus: null, amountPaise: BOOK_LINES[0]!.amountPaise };
  const pin = expected(); mount();
  const row = (await screen.findByText(line.description)).closest('tr')!;
  await userEvent.click(within(row).getByRole('button', { name: 'Match' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Match with a book entry' }));
  await userEvent.click(await dialog.findByRole('button', { name: 'Match' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body).toEqual({ journalLineId: BOOK_LINES[0]!.journalLineId, expected: pin });
});
it('does not set aside a different state after its dialog was opened', async () => {
  line = { ...line, status: 'unmatched', voucherId: null, voucherStatus: null }; mount();
  const row = (await screen.findByText(line.description)).closest('tr')!;
  await userEvent.click(within(row).getByRole('button', { name: 'Set aside' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Set this line aside' }));
  await userEvent.type(dialog.getByLabelText(/Reason/), 'Fictional reversed bank entry');
  line = { ...line, status: 'matched', journalLineId: newId() };
  await userEvent.click(dialog.getByRole('button', { name: 'Set aside' }));
  await dialog.findByText(/changed the match for this bank statement line/i); expect(writes).toEqual([]);
  expect(dialog.getByLabelText(/Reason/)).toHaveProperty('value', 'Fictional reversed bank entry');
});


it('retires changed actions when focus proves the same operator lost reconciliation permission', async () => {
  mount(); await screen.findAllByRole('button', { name: 'Release cancelled voucher' });
  actor = { ...original, role: 'manager' }; await focus();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Release cancelled voucher' })).toBeNull());
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Auto-match' })).toBeNull()); expect(writes).toEqual([]);
});
it('abandons an in-flight confirmation when the selected bank account changes', async () => {
  const dialog = await openRelease(), before = reads; let release!: () => void;
  gate = new Promise<void>(resolve => { release = resolve; });
  await userEvent.click(dialog.getByRole('button', { name: 'Release link' }));
  await waitFor(() => expect(reads).toBeGreaterThan(before));
  fireEvent.change(screen.getByLabelText('Bank account'), { target: { value: second.id } });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  gate = undefined; release(); await act(async () => { await Promise.resolve(); });
  expect(writes).toEqual([]);
});
it('pins the account and matched state for unmatch', async () => {
  line = { ...line, status: 'matched', journalLineId: newId() }; const pin = expected(); mount();
  await userEvent.click(await screen.findByRole('tab', { name: /^Matched/ }));
  const row = (await screen.findByText(line.description)).closest('tr')!;
  await userEvent.click(within(row).getByRole('button', { name: 'Unmatch' }));
  await waitFor(() => expect(writes).toHaveLength(1)); expect(writes[0]!.body).toEqual({ expected: pin });
});
it('pins the opening state for set-aside', async () => {
  line = { ...line, status: 'unmatched', voucherId: null, voucherStatus: null }; const pin = expected(); mount();
  const row = (await screen.findByText(line.description)).closest('tr')!;
  await userEvent.click(within(row).getByRole('button', { name: 'Set aside' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Set this line aside' }));
  await userEvent.type(dialog.getByLabelText(/Reason/), 'Fictional unmatched correction');
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Set aside' })).toHaveProperty('disabled', false));
  await userEvent.click(dialog.getByRole('button', { name: 'Set aside' }));
  await waitFor(() => expect(writes).toHaveLength(1)); expect(writes[0]!.body).toEqual({ reason: 'Fictional unmatched correction', expected: pin });
});
it('pins the operator for bulk auto-match', async () => {
  mount(); await userEvent.click(await screen.findByRole('button', { name: 'Auto-match' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ path: '/api/bank/auto-match', body: { accountId: bank.id, dateWindowDays: 7, expectedOperatorId: original.id } });
});


it('conceals cached bank amounts and source rows when focus proves office access was removed', async () => {
  mount(); await screen.findByText(formatRupees(bank.bookBalancePaise));
  actor = { ...original, role: 'supervisor' }; await focus();
  await waitFor(() => expect(screen.queryByText(formatRupees(bank.bookBalancePaise))).toBeNull());
  expect(screen.queryByText(line.description)).toBeNull(); expect(writes).toEqual([]);
});
it('clears stale summary values on a failed account refresh and repairs the same scope through explicit checking', async () => {
  mount(); await screen.findByText(formatRupees(bank.bookBalancePaise));
  server.use(http.get('/api/bank/accounts', () => HttpResponse.json({ code: 'OFFLINE', message: 'Bank accounts interrupted' }, { status: 503 })));
  await focus(); await screen.findAllByText('Bank accounts interrupted');
  expect(screen.queryByText(formatRupees(bank.bookBalancePaise))).toBeNull();
  server.use(http.get('/api/bank/accounts', () => HttpResponse.json(accounts)));
  await userEvent.click(screen.getByRole('button', { name: 'Check statement lines' }));
  await screen.findByText(formatRupees(bank.bookBalancePaise));
  await screen.findAllByRole('button', { name: 'Release cancelled voucher' }); expect(writes).toEqual([]);
});
it('pins voucher creation to the statement bank even though its outer account is the charge ledger', async () => {
  const ledger = newId(); line = { ...line, status: 'unmatched', voucherId: null, voucherStatus: null, amountPaise: -1770 }; const pin = expected();
  server.use(http.get('/api/accounts', () => HttpResponse.json([{ id: ledger, code: '5850', name: 'Fictional bank charges', systemKey: '5850', active: true, isGroup: false, isCashBank: false, requiresProject: false, controlPartyType: null }])),
    http.get('/api/vouchers/:id', () => HttpResponse.json({ code: 'UNAVAILABLE', message: 'Fictional saved draft' }, { status: 503 })));
  mount(); const row = (await screen.findByText(line.description)).closest('tr')!;
  await userEvent.click(within(row).getByRole('button', { name: 'Voucher' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Raise a payment voucher' }));
  await userEvent.selectOptions(await dialog.findByRole('combobox', { name: /^Charged to/ }), ledger);
  const save = dialog.getByRole('button', { name: 'Create draft voucher' });
  await waitFor(() => expect(save).toHaveProperty('disabled', false));
  await act(async () => { fireEvent.click(save); fireEvent.click(save); });
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body).toEqual({ accountId: ledger, partyId: null, projectId: null, narration: line.description, expected: pin });
});
it('does not auto-match an account that was switched during its fresh read', async () => {
  mount(); await screen.findByText(line.description); const before = reads; let release!: () => void;
  gate = new Promise<void>(resolve => { release = resolve; });
  await userEvent.click(screen.getByRole('button', { name: 'Auto-match' }));
  await waitFor(() => expect(reads).toBeGreaterThan(before));
  fireEvent.change(screen.getByLabelText('Bank account'), { target: { value: second.id } });
  await waitFor(() => expect(screen.getByLabelText('Bank account')).toHaveProperty('value', second.id));
  gate = undefined; release(); await screen.findByText(/selected bank account changed/i); expect(writes).toEqual([]);
});

it.each(['role', 'actor'] as const)('never publishes older authority after cached %s changes during a delayed focus check', async mode => {
  const dialog = await openRelease(); let release!: () => void, requested = 0;
  const wait = new Promise<void>(resolve => { release = resolve; });
  server.use(http.get('/api/me', async () => { const captured = { ...original }; requested++; await wait; return HttpResponse.json(captured); }));
  await focus(); await waitFor(() => expect(requested).toBeGreaterThan(0));
  const newer = mode === 'role' ? { ...original, role: 'supervisor' as const } : user('accountant');
  await act(async () => { qc.setQueryData(['me'], newer); });
  release(); await waitFor(() => expect(qc.isFetching({ queryKey: ['bank', 'line-check'] })).toBe(0));
  expect(qc.getQueryData(['me'])).toMatchObject({ id: newer.id, role: newer.role });
  expect(dialog.getByRole('button', { name: 'Release link' })).toHaveProperty('disabled', true);
  expect(dialog.queryByText('Fictional cancelled bank charge')).toBeNull(); expect(writes).toEqual([]);
});
it('says an unexpected release reply once', async () => {
  server.use(
    http.post('/api/bank/lines/:id/release-voucher', async ({ request }) => {
      writes.push({ path: new URL(request.url).pathname, body: await request.json() as Record<string, unknown> });
      return HttpResponse.json({ ...line, accountId: bank.id, status: 'matched' });
    }),
  );
  const dialog = await openRelease();
  await userEvent.click(dialog.getByRole('button', { name: 'Release link' }));
  await dialog.findByText('Release not confirmed');
  expect(dialog.getAllByText(/before (you )?try(ing)? again/)).toHaveLength(1);
  expectEachMessageOnce(document.body);
});
