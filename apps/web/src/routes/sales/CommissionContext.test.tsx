import type { ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, user } from '../../test-fixtures';
import { CommissionLedger } from './CommissionLedger';
import { todayIst } from '../../workflow';
import { expectEachMessageOnce } from '../../test-utils';
import { COMMISSIONS_KEY, type Commission } from './types';

vi.mock('@tanstack/react-router', async (original) => ({
  ...await original<typeof import('@tanstack/react-router')>(),
  Link: ({ to, params, children, ...props }: { to: string; params?: Record<string, string>; children?: ReactNode }) =>
    <a {...props} href={to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? '')}>{children}</a>,
}));
const server = setupServer();
const clients: QueryClient[] = [];
let current: Commission[];
let writes: Array<{ date: string; cashBankAccountId: string; expected: { operatorId: string; bookingId: string; bookingStage: string; netPaise: number; cancelledVoucherId: string | null } }>;
let requestFailure = false;
let release: (() => void) | undefined;
let delayed: Promise<void> | undefined;
const sample = (over: Partial<Commission> = {}): Commission => ({
  id: newId(), bookingId: newId(), bookingNo: 'BK/FICTIONAL/1', bookingStage: 'cancelled',
  projectCode: 'P-FICTIONAL', clientName: 'Fictional Client', unitNo: null,
  channelPartnerId: newId(), partnerName: 'Fictional Partner', partnerKyc: 'posted',
  basePaise: 10000000, bps: 100, amountPaise: 100000, tdsPaise: 2000, netPaise: 98000,
  status: 'approved', entryNo: 'CM/FICTIONAL/1', journalEntryId: newId(), approvedAt: '2026-12-01',
  voucherId: null, createdAt: '2026-12-01T00:00:00Z', cancelledVoucherId: '00000000-0000-4000-8000-000000000096', ...over,
});
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  release?.();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  server.resetHandlers();
});
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'fictional-token', refreshToken: 'fictional-refresh' });
  current = [sample()]; writes = []; requestFailure = false; delayed = undefined; release = undefined;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/commissions', async () => {
      if (delayed) await delayed;
      return requestFailure ? HttpResponse.json({ code: 'TEMPORARY', message: 'Could not check commissions' }, { status: 503 }) : HttpResponse.json(current);
    }),
    http.post('/api/commissions/:id/pay', async ({ request }) => {
      writes.push(await request.json() as typeof writes[number]);
      return HttpResponse.json({ voucherId: newId() }, { status: 201 });
    }),
  );
});
function mobile(value: boolean) {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: value, addEventListener: () => {}, removeEventListener: () => {} })));
}
function ledger(given?: Commission[], role: 'owner' | 'manager' | 'accountant' | 'supervisor' = 'owner') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  clients.push(client);
  const actor = user(role);
  client.setQueryData(['me'], actor);
  const partnerId = given ? current[0]!.channelPartnerId : undefined;
  const key = [...COMMISSIONS_KEY, partnerId ?? ''];
  const view = (rows?: Commission[]) => <QueryClientProvider client={client}><CommissionLedger partnerId={partnerId} rows={rows} /></QueryClientProvider>;
  const result = render(view(given));
  return { client, key, operatorId: actor.id, updateGiven: (rows: Commission[]) => result.rerender(view(rows)) };
}
async function openPay() {
  await userEvent.click(await screen.findByRole('button', { name: 'Pay' }));
  const dialog = screen.getByRole('dialog');
  await userEvent.selectOptions(within(dialog).getByLabelText('Pay from'), ACCOUNTS.cash.id);
  return dialog;
}
async function enable(dialog: HTMLElement) {
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', false));
}

it.each([false, true])('labels cancelled bookings beside their booking on phone=%s and in the payment context', async (phone) => {
  mobile(phone);
  ledger();
  expect(await screen.findByText('Booking cancelled')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Cancelled voucher' })).toHaveProperty('href', expect.stringContaining('/vouchers/00000000-0000-4000-8000-000000000096'));
  const dialog = await openPay();
  expect(within(dialog).getByText('Booking cancelled')).toBeTruthy();
  expect(within(dialog).getByText('Review this payable before proceeding.')).toBeTruthy();
  expect(within(dialog).queryByText(/payment was reversed/i)).toBeNull();
  expect(within(dialog).getByRole('link', { name: 'Cancelled voucher' })).toBeTruthy();
  expect(within(dialog).getByText(/Posting it clears the payable/)).toBeTruthy();
  expect(within(dialog).queryByText(/A draft payment voucher clears/)).toBeNull();
  await enable(dialog);
  expect(writes).toEqual([]);
});

it('shows cancellation in the embedded partner ledger and retains an accountant’s existing payment authority', async () => {
  mobile(false);
  const embedded = { ...current[0]!, partnerName: undefined, channelPartnerId: undefined };
  const { operatorId } = ledger([embedded], 'accountant');
  expect(await screen.findByText('Booking cancelled')).toBeTruthy();
  const dialog = await openPay();
  await enable(dialog);
  expect(within(dialog).getByText('Booking cancelled')).toBeTruthy();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ date: todayIst(), cashBankAccountId: ACCOUNTS.cash.id,
    expected: { operatorId, bookingId: embedded.bookingId, bookingStage: embedded.bookingStage, netPaise: embedded.netPaise, cancelledVoucherId: embedded.cancelledVoucherId ?? null } });
});

it('does not add cancellation claims for an active booking or expose payment to a supervisor', async () => {
  current = [sample({ bookingStage: 'booked' })];
  ledger(undefined, 'supervisor');
  expect(await screen.findByText('BK/FICTIONAL/1')).toBeTruthy();
  expect(screen.queryByText('Booking cancelled')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Pay' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Cancelled voucher' })).toBeNull();
});

it('lets a manager read a cancelled voucher without payment authority and keeps it separate from an active voucher', async () => {
  current = [sample({ voucherId: newId(), voucherNo: 'PV/FICTIONAL/2', voucherStatus: 'draft' })];
  ledger(undefined, 'manager');
  const old = await screen.findByRole('link', { name: 'Cancelled voucher' });
  const active = screen.getByRole('link', { name: /PV\/FICTIONAL\/2/ });
  expect(old.getAttribute('href')).not.toBe(active.getAttribute('href'));
  expect(screen.queryByRole('button', { name: 'Pay' })).toBeNull();
});

it.each([
  ['amount', { netPaise: 97000, tdsPaise: 3000 }],
  ['booking', { bookingId: '00000000-0000-4000-8000-000000000099', bookingNo: 'BK/FICTIONAL/2' }],
  ['paid status', { status: 'paid' as const, voucherId: '00000000-0000-4000-8000-000000000098' }],
  ['pending payment', { voucherId: '00000000-0000-4000-8000-000000000097' }],
])('blocks an already-open payment after refreshed %s changes while retaining the entered date and account', async (_label, change) => {
  const { client, key } = ledger();
  const dialog = await openPay();
  await enable(dialog);
  const date = within(dialog).getByLabelText('Date');
  await userEvent.clear(date); await userEvent.type(date, '2026-12-20');
  current = [{ ...current[0]!, ...change }];
  await act(async () => { await client.invalidateQueries({ queryKey: key }); });
  // A completed read can precede the batched observer notification. Check the
  // actual result, not the temporary disabled state during the request.
  await within(dialog).findByText(/commission (changed or is no longer available|has already been paid)/i);
  expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true);
  expect(within(dialog).getByLabelText('Date')).toHaveProperty('value', '2026-12-20');
  expect(within(dialog).getByLabelText('Pay from')).toHaveProperty('value', ACCOUNTS.cash.id);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create payment' }));
  expect(writes).toEqual([]);
});

it('blocks a missing commission while keeping the dialog and local payment inputs available for review', async () => {
  const { client, key } = ledger();
  const dialog = await openPay(); await enable(dialog);
  current = [];
  await act(async () => { await client.invalidateQueries({ queryKey: key }); });
  await within(dialog).findByText(/commission changed or is no longer available/i);
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true);
  expect(within(dialog).getByLabelText('Pay from')).toHaveProperty('value', ACCOUNTS.cash.id);
  expect(writes).toEqual([]);
});

it('blocks stale reads and transient errors, then checks again without writing or resetting inputs', async () => {
  const { client, key } = ledger();
  const dialog = await openPay(); await enable(dialog);
  delayed = new Promise<void>((r) => { release = r; });
  let refetch!: Promise<void>;
  act(() => { refetch = client.invalidateQueries({ queryKey: key }); });
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true));
  requestFailure = true;
  release!(); delayed = undefined;
  await act(async () => { await refetch; });
  expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true);
  expect(within(dialog).getByLabelText('Pay from')).toHaveProperty('value', ACCOUNTS.cash.id);
  requestFailure = false;
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check payable' }));
  await enable(dialog);
  expect(writes).toEqual([]);
});

it('keeps embedded payment context in sync when its provided rows change after opening', async () => {
  const { updateGiven } = ledger(current);
  const dialog = await openPay(); await enable(dialog);
  current = [{ ...current[0]!, bookingStage: 'booked' }];
  updateGiven(current);
  expect(within(dialog).queryByText('Booking cancelled')).toBeNull();
  expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true);
  expect(within(dialog).getByLabelText('Pay from')).toHaveProperty('value', ACCOUNTS.cash.id);
});

it('checks a new pending voucher even before the refreshed dialog has rendered', async () => {
  const { client, key } = ledger();
  const dialog = await openPay();
  await enable(dialog);
  const pay = within(dialog).getByRole('button', { name: 'Create payment' });
  act(() => {
    client.setQueryData(key, [{ ...current[0]!, voucherId: newId() }]);
    pay.click();
  });
  await within(dialog).findByText(/commission changed or is no longer available/i);
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(pay).toHaveProperty('disabled', true);
  expect(writes).toEqual([]);
  // Pass 7, 2.9: the status line already says the commission changed; no second banner says it again.
  expect(within(dialog).queryByRole('alert')).toBeNull();
  expectEachMessageOnce(dialog);
});

it('checks cached invalidation synchronously before posting from an already-open dialog', async () => {
  const { client, key } = ledger();
  const dialog = await openPay(); await enable(dialog);
  act(() => {
    void client.invalidateQueries({ queryKey: key, refetchType: 'none' });
    within(dialog).getByRole('button', { name: 'Create payment' }).click();
  });
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true));
  expect(writes).toEqual([]);
});

it('checks current payment authority before posting even when the displayed dialog has not rerendered yet', async () => {
  const { client } = ledger();
  const dialog = await openPay(); await enable(dialog);
  act(() => {
    client.setQueryData(['me'], user('supervisor'));
    within(dialog).getByRole('button', { name: 'Create payment' }).click();
  });
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true));
  expect(writes).toEqual([]);
});

it('starts only one payment request for two immediate clicks', async () => {
  let finish!: () => void, calls = 0;
  const gate = new Promise<void>((r) => { finish = r; });
  server.use(http.post('/api/commissions/:id/pay', async () => {
    calls++; await gate;
    return HttpResponse.json({ voucherId: newId() }, { status: 201 });
  }));
  ledger();
  const dialog = await openPay(); await enable(dialog);
  try {
    act(() => {
      const create = within(dialog).getByRole('button', { name: 'Create payment' });
      create.click(); create.click();
    });
    await waitFor(() => expect(calls).toBe(1));
  } finally { finish(); }
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls).toBe(1);
});

it.each([false, true])('refreshes an open payment on focus even with global focus refresh disabled, embedded=%s', async (embedded) => {
  current = [sample({ bookingStage: 'booked', cancelledVoucherId: null })];
  ledger(embedded ? current : undefined);
  const dialog = await openPay(); await enable(dialog);
  current = [{ ...current[0]!, bookingStage: 'cancelled', cancelledVoucherId: newId() }];
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  expect(await within(dialog).findByText('Booking cancelled')).toBeTruthy();
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true));
  expect(within(dialog).getByRole('link', { name: 'Cancelled voucher' }).getAttribute('href')).toBe('/vouchers/' + current[0]!.cancelledVoucherId);
  expect(within(dialog).getByLabelText('Pay from')).toHaveProperty('value', ACCOUNTS.cash.id);
  expect(writes).toEqual([]);
});

it('invalidates an open payment when only its cancelled voucher reference changes', async () => {
  const { client, key } = ledger();
  const dialog = await openPay(); await enable(dialog);
  current = [{ ...current[0]!, cancelledVoucherId: newId() }];
  await act(async () => { await client.invalidateQueries({ queryKey: key }); });
  expect(within(dialog).getByRole('link', { name: 'Cancelled voucher' }).getAttribute('href')).toBe('/vouchers/' + current[0]!.cancelledVoucherId);
  expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true);
  expect(within(dialog).getByLabelText('Pay from')).toHaveProperty('value', ACCOUNTS.cash.id);
  expect(writes).toEqual([]);
});

it('pins the opening operator so another authorized owner cannot continue that payment', async () => {
  const { client } = ledger();
  const dialog = await openPay(); await enable(dialog);
  act(() => {
    client.setQueryData(['me'], user('owner'));
    within(dialog).getByRole('button', { name: 'Create payment' }).click();
  });
  expect(await within(dialog).findByText(/commission payment was opened by a different login/)).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'Create payment' })).toHaveProperty('disabled', true);
  expect(within(dialog).getByLabelText('Pay from')).toHaveProperty('value', ACCOUNTS.cash.id);
  expect(writes).toEqual([]);
});
