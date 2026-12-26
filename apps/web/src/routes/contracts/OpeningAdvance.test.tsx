import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { issuedOrder } from './test-wo';

/** Pass 12, 4.3: an advance from before the ERP, offered on the issued order. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const rowId = newId();
let posted: unknown[];
let removed: string[];

function serve(role: 'accountant' | 'owner' | 'manager', wo = issuedOrder({ advancePaise: 0, advanceRecoveryBps: 0 })) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/work-orders/:id/holds', () => HttpResponse.json([])),
    http.get('/api/work-orders/:id/quality-holds', () => HttpResponse.json({ failures: [] })),
    http.get('/api/work-orders/:id/final-account', () => HttpResponse.json({ message: 'not in this test' }, { status: 404 })),
    http.get(`/api/work-orders/${wo.id}`, () => HttpResponse.json(wo)),
    http.get(`/api/work-orders/${wo.id}/opening-advances`, () => HttpResponse.json([{ openingRowId: rowId, openingNo: 'OB/26-27/00001', asOf: '2026-12-01', projectId: wo.projectId, amountPaise: 1_000_000, appliedPaise: 0, leftPaise: 1_000_000 }])),
    http.post(`/api/work-orders/${wo.id}/opening-advance`, async ({ request }) => {
      posted.push(await request.json());
      return HttpResponse.json({ applied: {}, payable: {} }, { status: 201 });
    }),
    http.delete(`/api/work-orders/${wo.id}/opening-advance/:applyId`, ({ params }) => {
      removed.push(String(params.applyId));
      return HttpResponse.json({});
    }),
  );
  return wo;
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = [];
  removed = [];
});

it('the issued order offers the opening advance', async () => {
  const wo = serve('accountant');
  const { container } = renderApp(`/work-orders/${wo.id}`);
  const offer = await screen.findByText('Verma Constructions (fictional) has ₹10,000.00 of advance from before the ERP. Apply to this order?');
  const box = offer.parentElement as HTMLElement;
  expect(screen.getByText('TDS on contractor advances: CA to confirm.')).toBeTruthy();
  // The order has no recovery share of its own, so one is asked for (10% to start).
  expect((within(box).getByLabelText(/^Recovered from each bill \(%\)/) as HTMLInputElement).value).toBe('10');
  await userEvent.click(within(box).getByRole('button', { name: 'Apply to this order' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toEqual({ openingRowId: rowId, amountPaise: 1_000_000, recoveryBps: 1000 });
  expectEachMessageOnce(container);
});

it('the order with a share of its own does not ask for one; the owner can take an applied one off', async () => {
  const applyId = newId();
  const wo = serve('owner', issuedOrder({ advancePaise: 500_000, advanceRecoveryBps: 1000, openingAdvances: [{ id: applyId, openingRowId: rowId, amountPaise: 400_000, recoveryBps: 1000, appliedAt: '2026-12-20T05:00:00Z' }] }));
  renderApp(`/work-orders/${wo.id}`);
  const offer = await screen.findByText(/has ₹10,000.00 of advance from before the ERP/);
  expect(within(offer.parentElement as HTMLElement).queryByLabelText(/^Recovered from each bill \(%\)/)).toBeNull();
  expect(screen.getByText('₹4,000.00 applied, recovered at 10% of each bill')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Take off this order' }));
  await waitFor(() => expect(removed).toEqual([applyId]));
});

it('a manager is not offered it', async () => {
  const wo = serve('manager');
  renderApp(`/work-orders/${wo.id}`);
  await screen.findByRole('heading', { level: 1 });
  expect(screen.queryByText(/of advance from before the ERP/)).toBeNull();
});
