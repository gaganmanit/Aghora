import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { VoucherForm } from './VoucherForm';
import { AccountsTab } from '../masters/AccountsTab';

/** Pass 11, 1.2: a new firm has no bank ledger; the payment form adds it and picks it. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const bankGroup = { ...ACCOUNTS.assets, id: '00000000-0000-4000-8000-00000000b120', code: '1120', systemKey: '1120', name: 'Bank Accounts', isGroup: true };
const newBank = { ...ACCOUNTS.bank, id: '00000000-0000-4000-8000-00000000b121', code: '1121', name: 'HDFC Bank ••4321', parentId: bankGroup.id };
const withoutBank = [bankGroup, ...Object.values(ACCOUNTS).filter((a) => a.id !== ACCOUNTS.bank.id)];
let accounts = withoutBank;

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  accounts = withoutBank;
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/accounts', () => HttpResponse.json(accounts)),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
  );
});

describe('Add bank account', () => {
  it('no bank: Add bank account in the picker, and the new one is chosen', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/accounts/bank', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        accounts = [...withoutBank, newBank];
        return HttpResponse.json(newBank, { status: 201 });
      }),
    );
    renderWithQuery(<VoucherForm type="payment" onSaved={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add bank account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add bank account' });
    await userEvent.type(within(dialog).getByLabelText('Bank'), 'HDFC Bank');
    await userEvent.type(within(dialog).getByLabelText(/Last digits/), '4321');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add the account' }));
    await waitFor(() => expect(body).toEqual({ bankName: 'HDFC Bank', lastDigits: '4321', ifsc: null }));
    await waitFor(() => expect((screen.getByLabelText('Paid from') as HTMLSelectElement).value).toBe(newBank.id));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add bank account' })).toBeNull();
  });

  it('a refusal is said once, in the dialog', async () => {
    server.use(
      http.post('/api/accounts/bank', () =>
        HttpResponse.json({ code: 'BANK_ACCOUNT_EXISTS', message: 'HDFC Bank ••4321 is already in the books with these last digits. Use it, or check the number.' }, { status: 409 }),
      ),
    );
    renderWithQuery(<VoucherForm type="payment" onSaved={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add bank account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add bank account' });
    await userEvent.type(within(dialog).getByLabelText('Bank'), 'HDFC Bank');
    await userEvent.type(within(dialog).getByLabelText(/Last digits/), '4321');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add the account' }));
    expect(await within(dialog).findByText(/already in the books/)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });
});

describe('Masters: rename or retire a ledger', () => {
  it('Rename and Make inactive only on ledgers the firm made', async () => {
    const patches: { id: string; body: unknown }[] = [];
    accounts = Object.values(ACCOUNTS);
    server.use(
      http.patch('/api/accounts/:id', async ({ request, params }) => {
        const body = await request.json();
        patches.push({ id: String(params.id), body });
        return HttpResponse.json({ ...ACCOUNTS.bank, ...(body as object) });
      }),
    );
    renderWithQuery(<AccountsTab />);
    const bankRow = (await screen.findByText('HDFC Bank')).closest('tr')!;
    const cashRow = screen.getByText('Cash in Hand').closest('tr')!;
    expect(within(cashRow).queryByRole('button', { name: 'Rename' })).toBeNull();
    expect(within(cashRow).queryByRole('button', { name: 'Make inactive' })).toBeNull();
    await userEvent.click(within(bankRow).getByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: /Rename 1121/ });
    const name = within(dialog).getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'HDFC Bank ••4321');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(patches).toEqual([{ id: ACCOUNTS.bank.id, body: { name: 'HDFC Bank ••4321' } }]));
    await userEvent.click(within(bankRow).getByRole('button', { name: 'Make inactive' }));
    await waitFor(() => expect(patches[1]).toEqual({ id: ACCOUNTS.bank.id, body: { active: false } }));
  });
});

describe('Group 1 adoption: each message once', () => {
  it('a ledger with a balance says so once', async () => {
    accounts = Object.values(ACCOUNTS);
    server.use(
      http.patch('/api/accounts/:id', () =>
        HttpResponse.json({ code: 'LEDGER_HAS_BALANCE', message: 'This ledger still has a balance of ₹1,000.00 Dr. Move it to another ledger with a journal voucher first, then make it inactive.' }, { status: 409 }),
      ),
    );
    renderWithQuery(<AccountsTab />);
    const bankRow = (await screen.findByText('HDFC Bank')).closest('tr')!;
    await userEvent.click(within(bankRow).getByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: /Rename 1121/ });
    await userEvent.type(within(dialog).getByLabelText('Name'), ' Main');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    expect(await within(dialog).findByText(/still has a balance/)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });
});
