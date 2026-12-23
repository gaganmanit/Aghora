import { CASH_LIMIT_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { VoucherDetail } from './types';

/** Pass 9, 1.2: cash limits on the voucher page. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');
const owner = user('owner');

function voucher(over: Partial<VoucherDetail> = {}): VoucherDetail {
  return {
    id: newId(), type: 'payment', date: '2027-01-12', narration: 'Sand', projectId: null, status: 'draft', docNo: null, journalEntryId: null,
    createdBy: accountant.id, createdByName: 'Asha', createdByRole: 'accountant', createdAt: '2027-01-12T05:00:00Z', updatedAt: '2027-01-12T05:00:00Z', amountPaise: 500_000,
    lines: [
      { accountId: ACCOUNTS.creditors.id, partyId: PARTIES.vendor.id, projectId: null, debitPaise: 500_000, creditPaise: 0, narration: null },
      { accountId: ACCOUNTS.cash.id, partyId: null, projectId: null, debitPaise: 0, creditPaise: 500_000, narration: null },
    ],
    attachments: [], history: [],
    cashWarnings: [{ kind: 'payment', partyId: PARTIES.vendor.id, partyName: 'Shree Traders', date: '2027-01-12', totalPaise: 1_100_000, limitPaise: 1_000_000 }],
    ...over,
  };
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: params.key === 'approval.owner_self_approve' ? false : null })),
  );
});

describe('cash limits on a voucher', () => {
  it('warning shows the total and the CA note once', async () => {
    const v = voucher();
    server.use(http.get('/api/me', () => HttpResponse.json(accountant)), http.get(`/api/vouchers/${v.id}`, () => HttpResponse.json(v)));
    const { container } = renderApp(`/vouchers/${v.id}`);
    const warning = await screen.findByRole('status', { name: 'Cash limit' });
    expect(within(warning).getByText(/Cash paid to Shree Traders on 12 Jan 2027: ₹11,000, above ₹10,000\./)).toBeTruthy();
    expect(screen.getAllByText(CASH_LIMIT_NOTE)).toHaveLength(1);
    expectEachMessageOnce(container);
  });

  it("owner approves a cash receipt of ₹2 lakh only with a reason", async () => {
    const v = voucher({
      type: 'receipt', status: 'verified', amountPaise: 20_000_000,
      lines: [
        { accountId: ACCOUNTS.cash.id, partyId: null, projectId: null, debitPaise: 20_000_000, creditPaise: 0, narration: null },
        { accountId: ACCOUNTS.debtors.id, partyId: PARTIES.client.id, projectId: null, debitPaise: 0, creditPaise: 20_000_000, narration: null },
      ],
      cashWarnings: [{ kind: 'receipt', partyId: PARTIES.client.id, partyName: 'Acme Homes', date: '2027-01-12', totalPaise: 20_000_000, limitPaise: 20_000_000 }],
    });
    let body: unknown;
    server.use(
      http.get('/api/me', () => HttpResponse.json(owner)),
      http.get(`/api/vouchers/${v.id}`, () => HttpResponse.json(v)),
      http.post(`/api/vouchers/${v.id}/approve`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...v, status: 'posted', docNo: 'RV/26-27/00001' });
      }),
    );
    const { container } = renderApp(`/vouchers/${v.id}`);
    await screen.findByText(/Cash received from Acme Homes on 12 Jan 2027: ₹2,00,000/);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Approve with a reason' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(await within(dialog).findByText('Enter a reason')).toBeTruthy();
    await userEvent.type(within(dialog).getByLabelText('Why is this cash accepted?'), 'Client paid at site; CA informed');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(body).toEqual({ cashLimitReason: 'Client paid at site; CA informed' }));
    expectEachMessageOnce(container);
  });

  it('a cash receipt with no party warns and is approved as usual (review M-5)', async () => {
    const v = voucher({
      type: 'receipt', status: 'verified', amountPaise: 25_000_000,
      lines: [
        { accountId: ACCOUNTS.cash.id, partyId: null, projectId: null, debitPaise: 25_000_000, creditPaise: 0, narration: null },
        { accountId: ACCOUNTS.debtors.id, partyId: null, projectId: null, debitPaise: 0, creditPaise: 25_000_000, narration: null },
      ],
      cashWarnings: [{ kind: 'receipt', partyId: null, partyName: null, noParty: true, date: '2027-01-21', totalPaise: 25_000_000, limitPaise: 20_000_000 }],
    });
    server.use(
      http.get('/api/me', () => HttpResponse.json(owner)),
      http.get(`/api/vouchers/${v.id}`, () => HttpResponse.json(v)),
    );
    const { container } = renderApp(`/vouchers/${v.id}`);
    await screen.findByText(/Cash received on 21 Jan 2027 with no party named: ₹2,50,000.*Name who paid/);
    expect(screen.queryByRole('button', { name: 'Approve with a reason' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
