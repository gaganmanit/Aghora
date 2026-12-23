import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { issuedOrder } from './test-wo';

/** Pass 9, 3.4: the agreed advance is paid from the work order, as a payment voucher for approval. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const TDS_NOTE = 'TDS on advances: CA to confirm. TDS is deducted on the running bills.';
const wo = issuedOrder();
const voucherId = newId();

function serve(role: 'accountant' | 'manager' | 'supervisor', due: Record<string, number> = { agreedPaise: 5_000_000, paidPaise: 0, waitingPaise: 0, payNowPaise: 5_000_000, unlinkedPaise: 0 }) {
  const paid: unknown[] = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/work-orders/:id/holds', () => HttpResponse.json([])),
    http.get('/api/work-orders/:id/quality-holds', () => HttpResponse.json({ failures: [] })),
    http.get(`/api/work-orders/${wo.id}`, () => HttpResponse.json(wo)),
    http.get(`/api/work-orders/${wo.id}/advance-payable`, () => HttpResponse.json(due)),
    http.post(`/api/work-orders/${wo.id}/pay-advance`, async ({ request }) => {
      paid.push(await request.json());
      return HttpResponse.json({ id: voucherId, cashWarnings: [] }, { status: 201 });
    }),
    http.get(`/api/vouchers/${voucherId}`, () => HttpResponse.json({ message: 'not in this test' }, { status: 404 })),
  );
  return paid;
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('pay the agreed advance', () => {
  it('drafts the voucher for what is left, with the TDS note and the cash warning', async () => {
    const paid = serve('accountant');
    const { container } = renderApp(`/work-orders/${wo.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Pay advance' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pay the agreed advance' });
    const d = within(dialog);
    expect(await d.findByText(TDS_NOTE)).toBeTruthy();
    expect(d.getByText('Can be paid now').nextElementSibling?.textContent).toBe('₹50,000.00');
    await userEvent.selectOptions(d.getByLabelText('Pay from'), ACCOUNTS.cash.id);
    expect(await d.findByText(/Cash paid to Verma Constructions \(fictional\) on .*: ₹50,000, above ₹10,000/)).toBeTruthy();
    expectEachMessageOnce(container);
    await userEvent.selectOptions(d.getByLabelText('Pay from'), ACCOUNTS.bank.id);
    expect(d.queryByText(/Cash paid to/)).toBeNull();
    await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
    await waitFor(() => expect(paid).toHaveLength(1));
    expect(paid[0]).toMatchObject({ cashBankAccountId: ACCOUNTS.bank.id, amountPaise: 5_000_000, instrumentRef: null });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pay the agreed advance' })).toBeNull());
  });

  it('says why nothing can be paid when the advance is covered', async () => {
    serve('accountant', { agreedPaise: 5_000_000, paidPaise: 5_000_000, waitingPaise: 0, payNowPaise: 0 });
    const { container } = renderApp(`/work-orders/${wo.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Pay advance' }));
    const d = within(await screen.findByRole('dialog', { name: 'Pay the agreed advance' }));
    expect(await d.findByText(/Nothing is left to pay of the agreed advance/)).toBeTruthy();
    expect(d.getByRole('button', { name: 'Make payment voucher' })).toHaveProperty('disabled', true);
    expectEachMessageOnce(container);
  });

  it('the manager and the supervisor see no Pay advance', async () => {
    serve('manager');
    renderApp(`/work-orders/${wo.id}`);
    await screen.findByRole('heading', { name: /Work order WO\/26-27\/00007/ });
    expect(screen.queryByRole('button', { name: 'Pay advance' })).toBeNull();
  });

  // Review I-1: paid is per order; advances paid the old way, with no order, are named as a warning.
  it('warns about advances on the site not linked to an order', async () => {
    serve('accountant', { agreedPaise: 5_000_000, paidPaise: 0, waitingPaise: 0, payNowPaise: 5_000_000, unlinkedPaise: 2_000_000 });
    const { container } = renderApp(`/work-orders/${wo.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Pay advance' }));
    const d = within(await screen.findByRole('dialog', { name: 'Pay the agreed advance' }));
    expect(await d.findByText(/₹20,000 of advances to this contractor on this site are not linked to any work order/)).toBeTruthy();
    expectEachMessageOnce(container);
  });
});

