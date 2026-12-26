import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { ERROR_MESSAGES, PAY_BILLS_OLDER_FIRST_NOTE } from '@aghora/shared';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 12, 4.4: one payment for a contractor's bills on several jobs, from his page. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const KISHAN = newId();
const OTHER_SITE = { id: newId(), name: 'Sharma Villa (fictional)' };
const bill = (docNo: string, kind: 'ra_bill' | 'purchase_bill', date: string, paise: number, site = { id: PROJECT.id, name: PROJECT.name }) => ({
  kind, id: newId(), docNo, date, projectId: site.id, projectName: site.name, docPaise: paise, openPaise: paise, payNowPaise: paise,
});
const BILLS = [
  bill('RA/26-27/00004', 'ra_bill', '2026-12-06', 1_128_000),
  bill('RA/26-27/00007', 'ra_bill', '2026-12-08', 1_128_000, OTHER_SITE),
  bill('KBL-12', 'purchase_bill', '2026-12-09', 1_944_000, OTHER_SITE),
];
const detail = {
  id: KISHAN, name: 'Kishan Brick Labour (fictional)', gstin: null, pan: null, stateCode: '23', phone: null, address: null, trade: null, active: true,
  profile: null, suggestedTdsSection: null, rateCards: [], workOrders: [], raBills: [],
  payablePaise: 4_200_000, retentionHeldPaise: 0, advanceOutstandingPaise: 0, billedGrossPaise: 0, openWorkOrders: 0, workOrderValuePaise: 0,
};
let posts: Array<Record<string, unknown>>;
let refuse: boolean;

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posts = [];
  refuse = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/norms', () => HttpResponse.json([])),
    http.get(`/api/contractors/${KISHAN}`, () => HttpResponse.json(detail)),
    http.get(`/api/parties/${KISHAN}/statement`, () =>
      HttpResponse.json({ party: { id: KISHAN, name: detail.name, type: 'contractor', phone: null }, from: '2026-04-01', to: '2026-12-12', openingPaise: 0, rows: [], closingPaise: 4_200_000, side: 'we_owe', open: [] }),
    ),
    http.get(`/api/parties/${KISHAN}/pay-bills`, () => HttpResponse.json({ bills: BILLS, payNowTotalPaise: 4_200_000, waitingPaise: 0 })),
    http.post(`/api/parties/${KISHAN}/pay-bills`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>);
      if (refuse) return HttpResponse.json({ code: 'PAY_MORE_THAN_DUE', message: ERROR_MESSAGES.PAY_BILL_MORE_THAN_DUE('KBL-12', '₹19,000') }, { status: 422 });
      return HttpResponse.json({ id: newId(), type: 'payment', status: 'draft', docNo: null }, { status: 201 });
    }),
    http.get('/api/vouchers/:id', () => HttpResponse.json({ code: 'STOP', message: 'Voucher page not needed in this test.' }, { status: 404 })),
  );
});

async function openDialog() {
  const view = renderApp(`/contractors/${KISHAN}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Pay' }));
  const d = within(await screen.findByRole('dialog'));
  await d.findByRole('list', { name: 'Open bills' });
  return { d, ...view };
}

it('ticking three bills shows one total', async () => {
  const { d, container } = await openDialog();
  expect(d.getByText('3 bills ticked')).toBeTruthy();
  expect(d.getByText('Total ₹42,000.00')).toBeTruthy();
  expect(d.getByRole('checkbox', { name: /^RA\/26-27\/00007, Sharma Villa \(fictional\)/ })).toBeTruthy();
  await userEvent.selectOptions(d.getByLabelText('Pay from'), ACCOUNTS.bank.id);
  await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({
    cashBankAccountId: ACCOUNTS.bank.id,
    bills: BILLS.map((b) => ({ kind: b.kind, id: b.id, amountPaise: b.payNowPaise })),
    requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  expectEachMessageOnce(container);
});

it('skipping an older bill says it is settled first', async () => {
  const { d } = await openDialog();
  expect(d.queryByText(PAY_BILLS_OLDER_FIRST_NOTE)).toBeNull();
  await userEvent.click(d.getByRole('checkbox', { name: /^RA\/26-27\/00004/ }));
  expect(d.getByText(PAY_BILLS_OLDER_FIRST_NOTE)).toBeTruthy();
  expect(d.getByText('Total ₹30,720.00')).toBeTruthy();
  // Leaving the newest off skips nothing older.
  await userEvent.click(d.getByRole('checkbox', { name: /^RA\/26-27\/00004/ }));
  await userEvent.click(d.getByRole('checkbox', { name: /^KBL-12/ }));
  expect(d.queryByText(PAY_BILLS_OLDER_FIRST_NOTE)).toBeNull();
});

it('the request id is kept after a refusal', async () => {
  refuse = true;
  const { d, container } = await openDialog();
  await userEvent.selectOptions(d.getByLabelText('Pay from'), ACCOUNTS.bank.id);
  await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
  expect(await d.findByText(ERROR_MESSAGES.PAY_BILL_MORE_THAN_DUE('KBL-12', '₹19,000'))).toBeTruthy();
  expectEachMessageOnce(container);
  refuse = false;
  await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]!.requestId).toBe(posts[0]!.requestId);
});

it('a manager sees no Pay', async () => {
  server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))));
  renderApp(`/contractors/${KISHAN}`);
  await screen.findByRole('heading', { level: 1, name: detail.name });
  expect(screen.queryByRole('button', { name: 'Pay' })).toBeNull();
});
