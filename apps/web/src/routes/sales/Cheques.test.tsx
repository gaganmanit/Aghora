import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { Cheque } from './ChequesPage';
import type { ClientReceipt } from './ReceiptPrintPage';

/** Pass 13, 2.5 (research B3): the cheque list, at 390 px. Fictional names, banks and figures. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const cheque = (over: Partial<Cheque>): Cheque => ({
  id: newId(), bookingId: 'b1', bookingNo: 'BK/26-27/0012', partyId: 'c1', clientName: 'Fictional Buyer A', kind: 'cheque', number: '100101', drawnOn: 'State Bank of India (fictional)',
  chequeDate: '2026-12-26', amountPaise: 5_310_000, status: 'in_hand', voucherId: null, voucherNo: null, voucherStatus: null, depositedOn: null, returnedOn: null, returnReason: null,
  reversalEntryId: null, bankLineMatched: false, due: true, createdByName: 'Asha', createdAt: '2026-12-26T05:00:00Z', ...over,
});

let me: SessionUser;
let rows: Cheque[];
let deposits: Array<Record<string, unknown>>;
let returns: Array<Record<string, unknown>>;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  deposits = [];
  returns = [];
  rows = [
    cheque({ id: 'in-hand' }),
    cheque({ id: 'ahead', number: '100102', chequeDate: '2027-01-10', due: false }),
    cheque({ id: 'posted', number: '100103', status: 'deposited', voucherId: 'v1', voucherNo: 'RV/26-27/00031', voucherStatus: 'posted', depositedOn: '2026-12-22' }),
    cheque({ id: 'back', number: '100104', status: 'returned', voucherId: 'v2', voucherNo: 'RV/26-27/00029', voucherStatus: 'posted', depositedOn: '2026-12-20', returnedOn: '2026-12-24', returnReason: 'Funds insufficient' }),
  ];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/cheques', () => HttpResponse.json(rows)),
    http.post('/api/cheques/:id/deposit', async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.cashBankAccountId === ACCOUNTS.cash.id) return HttpResponse.json({ code: 'CHEQUE_TO_BANK', message: 'A cheque goes into a bank account, not cash in hand. Pick the bank it was paid into.' }, { status: 422 });
      deposits.push({ id: params.id, ...body });
      rows = rows.map((c) => (c.id === params.id ? { ...c, status: 'deposited', voucherId: 'v9', voucherStatus: 'draft', depositedOn: body.depositedOn as string } : c));
      return HttpResponse.json({ voucherId: 'v9' }, { status: 201 });
    }),
    http.post('/api/cheques/:id/return', async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      returns.push({ id: params.id, ...body });
      rows = rows.map((c) => (c.id === params.id ? { ...c, status: 'returned', returnedOn: body.returnedOn as string, returnReason: body.reason as string } : c));
      return HttpResponse.json(rows.find((c) => c.id === params.id));
    }),
  );
});

describe('Cheques (Pass 13, 2.5)', () => {
  it('at 390 px: in hand, due, deposited and returned; deposit into cash is said once', async () => {
    me = user('accountant');
    const { container } = renderApp('/cheques');
    const list = await screen.findByRole('list', { name: 'Cheques' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]!.textContent).toContain('Due to deposit');
    expect(items[1]!.textContent).toContain('Not before 10 Jan 2027');
    expect(items[3]!.textContent).toContain('Cheque returned on 24 Dec 2026: Funds insufficient. The owner reverses its receipt.');
    // Only the owner reverses a receipt.
    expect(within(items[3]!).queryByRole('button', { name: 'Reverse receipt' })).toBeNull();
    expectEachMessageOnce(container);

    await userEvent.click(within(items[0]!).getByRole('button', { name: 'Deposit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Deposit' });
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Into the bank' }), ACCOUNTS.cash.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make receipt' }));
    expect(await within(dialog).findByText('A cheque goes into a bank account, not cash in hand. Pick the bank it was paid into.')).toBeTruthy();
    expectEachMessageOnce(container);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Into the bank' }), ACCOUNTS.bank.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make receipt' }));
    await waitFor(() => expect(deposits).toHaveLength(1));
    expect(deposits[0]).toMatchObject({ id: 'in-hand', cashBankAccountId: ACCOUNTS.bank.id, kind: 'payment', requestId: expect.any(String) });
  });

  it('the accountant records a returned cheque; the owner reverses its receipt', async () => {
    me = user('accountant');
    renderApp('/cheques');
    const list = await screen.findByRole('list', { name: 'Cheques' });
    const posted = within(list).getAllByRole('listitem')[2]!;
    await userEvent.click(within(posted).getByRole('button', { name: 'Cheque returned' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cheque returned' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: "Bank's reason" }), 'Signature differs');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Record return' }));
    await waitFor(() => expect(returns).toHaveLength(1));
    expect(returns[0]).toMatchObject({ id: 'posted', reason: 'Signature differs' });
  });

  it('the owner sees Reverse receipt on a returned cheque', async () => {
    me = user('owner');
    renderApp('/cheques');
    const list = await screen.findByRole('list', { name: 'Cheques' });
    expect(within(within(list).getAllByRole('listitem')[3]!).getByRole('button', { name: 'Reverse receipt' })).toBeTruthy();
  });

  it('the receipt print of a returned cheque says so, with no WhatsApp', async () => {
    me = user('accountant');
    const bookingId = newId();
    const receiptId = newId();
    const receipt: ClientReceipt = {
      rvNo: 'RV/26-27/00029', date: '2026-12-20', client: { name: 'Fictional Buyer A', address: null, phone: '9876543210' }, bookingNo: 'BK/26-27/0012', projectName: 'Fictional House',
      unitOrSite: 'Bhopal', amountPaise: 5_310_000, amountInWords: 'Fifty-three thousand one hundred rupees only', instrumentRef: 'Cheque 100104', cashOrBank: 'bank', tdsPaise: 0, tdsSection: null, stageName: null,
      chequeReturnedOn: '2026-12-24',
    };
    server.use(http.get(`/api/bookings/${bookingId}/receipts/${receiptId}`, () => HttpResponse.json(receipt)));
    renderApp(`/bookings/${bookingId}/receipts/${receiptId}/print`);
    expect((await screen.findByRole('note')).textContent).toContain('Cheque returned on 24 Dec 2026.');
    expect(screen.queryByRole('link', { name: 'Send on WhatsApp' })).toBeNull();
  });
});
