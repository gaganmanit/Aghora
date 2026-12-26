import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES, PAY_FIFO_NOTE } from '@aghora/shared';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 8, 1.2: the bill's pay status and the Pay dialog. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const BILL_ID = '0b1e7d3a-1111-4c2d-8e5f-000000000009';
const VOUCHER_ID = '0b1e7d3a-1111-4c2d-8e5f-0000000000aa';
let me = user('accountant');
let paid: Record<string, unknown> | undefined;
let payStatus = 409;

const bill = (extra: Record<string, unknown> = {}) => ({
  id: BILL_ID, partyId: PARTIES.vendor.id, partyName: 'Sharma Traders', billNo: 'ST-54', billDate: '2026-12-01', fy: '26-27', projectId: PROJECT.id, placeOfSupply: '23', interState: false,
  tdsSection: null, notes: null, status: 'posted', docNo: 'PB/26-27/00007', createdBy: 'someone', createdAt: NOW, updatedAt: NOW,
  taxablePaise: 5_400_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 5_400_000, tdsPaise: 0, payablePaise: 5_400_000,
  lines: [{ id: 'bl-1', lineNo: 1, description: 'Cement', hsnSac: null, accountId: ACCOUNTS.materials.id, projectId: PROJECT.id, qty: '1.000', unit: 'lot', gstBps: 0, itcEligible: true, ratePaise: 5_400_000, taxablePaise: 5_400_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }],
  history: [], debitNotes: [], debitNotesPaise: 0,
  ...extra,
});

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  me = user('accountant');
  paid = undefined;
  payStatus = 201;
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/purchase-bills/${BILL_ID}`, () => HttpResponse.json(bill())),
    http.get(`/api/purchase-bills/${BILL_ID}/payable`, () =>
      HttpResponse.json({ docPaise: 5_400_000, openPaise: 3_400_000, waitingPaise: 0, payNowPaise: 3_400_000, status: 'part_paid' }),
    ),
    http.post(`/api/purchase-bills/${BILL_ID}/pay`, async ({ request }) => {
      paid = (await request.json()) as Record<string, unknown>;
      if (payStatus === 409) return HttpResponse.json({ code: 'NOTHING_LEFT_TO_PAY', message: ERROR_MESSAGES.NOTHING_LEFT_TO_PAY }, { status: 409 });
      return HttpResponse.json({ id: VOUCHER_ID, type: 'payment', status: 'draft', docNo: null }, { status: 201 });
    }),
    http.get('/api/vouchers/:id', () => HttpResponse.json({ code: 'STOP', message: 'Voucher page not needed in this test.' }, { status: 404 })),
  );
});

describe('Pay a bill', () => {
  it('badge and pay dialog', async () => {
    const { container } = renderApp(`/bills/${BILL_ID}`);
    expect(await screen.findByText('Part paid (₹34,000 left)')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Pay' }));
    const d = within(await screen.findByRole('dialog', { name: 'Pay bill ST-54' }));
    expect(d.getByText(PAY_FIFO_NOTE)).toBeTruthy();
    const amount = d.getByLabelText(/^Amount/) as HTMLInputElement;
    await waitFor(() => expect(amount.value).toBe('34000.00'));
    await userEvent.selectOptions(d.getByLabelText('Pay from'), ACCOUNTS.bank.id);
    await userEvent.type(d.getByLabelText(/Cheque \/ UTR no\./), 'HDFC0000777');
    await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
    await waitFor(() => expect(paid).toBeDefined());
    expect(paid).toMatchObject({ cashBankAccountId: ACCOUNTS.bank.id, amountPaise: 3_400_000, instrumentRef: 'HDFC0000777' });
    expect(typeof paid!.date).toBe('string');
    expectEachMessageOnce(container);
  });

  it('says once when nothing is left to pay', async () => {
    payStatus = 409;
    const { container } = renderApp(`/bills/${BILL_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Pay' }));
    const d = within(await screen.findByRole('dialog', { name: 'Pay bill ST-54' }));
    await userEvent.selectOptions(d.getByLabelText('Pay from'), ACCOUNTS.bank.id);
    await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
    expect(await d.findByText(ERROR_MESSAGES.NOTHING_LEFT_TO_PAY)).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a paid bill offers no Pay, and a manager gets no Pay button', async () => {
    server.use(
      http.get(`/api/purchase-bills/${BILL_ID}/payable`, () =>
        HttpResponse.json({ docPaise: 5_400_000, openPaise: 0, waitingPaise: 0, payNowPaise: 0, status: 'paid' }),
      ),
    );
    renderApp(`/bills/${BILL_ID}`);
    expect(await screen.findByText('Paid')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pay' })).toBeNull();
  });

  it('a manager sees the badge but cannot pay', async () => {
    me = user('manager');
    renderApp(`/bills/${BILL_ID}`);
    expect(await screen.findByText('Part paid (₹34,000 left)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pay' })).toBeNull();
  });
});

describe('Bills list', () => {
  it('shows each posted bill’s pay status and lists bills to pay, MSME first', async () => {
    server.use(
      http.get('/api/purchase-bills', () => HttpResponse.json([{ ...bill(), payStatus: { status: 'part_paid', openPaise: 3_400_000 } }])),
      http.get('/api/payables/due', () =>
        HttpResponse.json([
          { id: BILL_ID, kind: 'purchase_bill', docNo: 'ST-54', partyId: PARTIES.vendor.id, partyName: 'Sharma Traders', projectId: PROJECT.id, projectName: PROJECT.name, date: '2026-12-01', dueDate: '2026-12-08', outstandingPaise: 3_400_000, msmeType: 'micro' },
        ]),
      ),
    );
    const { container } = renderApp('/bills');
    expect((await screen.findAllByText('Part paid (₹34,000 left)')).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('tab', { name: 'Bills to pay' }));
    expect((await screen.findAllByText('MSME micro')).length).toBeGreaterThan(0);
    expect(screen.getByText(/Paid by earlier payments first, oldest bill first\./)).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
