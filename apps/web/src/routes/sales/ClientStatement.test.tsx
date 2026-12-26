import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { PartyStatement } from '../reports/PartyStatementPage';
import type { DemandPayments } from './ClientStatement';

// Pass 8, 2.4: the client's statement from the booking, with the stages and a WhatsApp reminder.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const bookingId = newId();
const clientId = newId();
const projectId = newId();
const reminder = 'Dear Fictional Verma, stage Roof slab of ₹5,00,000 was due on 15 Dec 2026. Balance due today ₹3,00,000. – Aghora Buildcon';

function statement(phone: string | null): PartyStatement {
  return {
    party: { id: clientId, name: 'Fictional Verma', type: 'client', phone }, from: '2026-04-01', to: '2026-12-22', openingPaise: 0,
    rows: [
      { date: '2026-11-25', docNo: 'SI/26-27/0001', narration: 'Demand: Plinth', debitPaise: 100_000_000, creditPaise: 0, balancePaise: 100_000_000 },
      { date: '2026-12-08', docNo: 'SI/26-27/0002', narration: 'Demand: Roof slab', debitPaise: 50_000_000, creditPaise: 0, balancePaise: 150_000_000 },
      { date: '2026-12-10', docNo: 'RV/26-27/0001', narration: 'Stage payment', debitPaise: 0, creditPaise: 120_000_000, balancePaise: 30_000_000 },
    ],
    closingPaise: 30_000_000, side: 'they_owe', open: [],
  };
}
const payments: DemandPayments = {
  booking: { id: bookingId, bookingNo: 'BK/26-27/007', clientName: 'Fictional Verma', phone: null }, asOf: '2026-12-22', balanceDuePaise: 30_000_000,
  rows: [
    { kind: 'stage', name: 'Plinth', label: 'stage Plinth', amountPaise: 100_000_000, invoiceId: newId(), invoiceNo: 'SI/26-27/0001', demandedOn: '2026-11-25', dueDate: '2026-12-01', outstandingPaise: 0, paid: true, overdue: false },
    { kind: 'stage', name: 'Roof slab', label: 'stage Roof slab', amountPaise: 50_000_000, invoiceId: newId(), invoiceNo: 'SI/26-27/0002', demandedOn: '2026-12-08', dueDate: '2026-12-15', outstandingPaise: 30_000_000, paid: false, overdue: true },
    { kind: 'stage', name: 'Finishing', label: 'stage Finishing', amountPaise: 50_000_000, invoiceId: null, invoiceNo: null, demandedOn: null, dueDate: null, outstandingPaise: 0, paid: false, overdue: false },
  ],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get(`/api/bookings/${bookingId}/stage-payments`, () => HttpResponse.json(payments)),
  );
});

const open = () => renderApp(`/bookings/${bookingId}/statement?clientId=${clientId}&projectId=${projectId}`);

it('no mobile number uses the generic link', async () => {
  server.use(
    http.get(`/api/parties/${clientId}/statement`, () => HttpResponse.json(statement(null))),
    http.get(`/api/bookings/${bookingId}/reminder-text`, () => HttpResponse.json({ text: reminder, phone: null })),
  );
  open();
  const remind = await screen.findByRole('link', { name: 'Remind on WhatsApp' });
  expect(remind.getAttribute('href')!.startsWith('https://wa.me/?text=')).toBe(true);
  expect(decodeURIComponent(remind.getAttribute('href')!)).toContain('Balance due today ₹3,00,000');
  const stages = screen.getByRole('table', { name: 'Stages of BK/26-27/007' });
  expect(within(stages).getAllByRole('row').map((r) => r.textContent)).toEqual([
    expect.stringContaining('Stage'),
    expect.stringMatching(/Plinth.*Paid/),
    expect.stringMatching(/Roof slab.*₹3,00,000 due/),
    expect.stringMatching(/Finishing.*Not demanded/),
  ]);
  expect(screen.getByText('Balance due today ₹3,00,000')).toBeTruthy();
});

it("a client's mobile number opens their chat", async () => {
  server.use(
    http.get(`/api/parties/${clientId}/statement`, () => HttpResponse.json(statement('9876543210'))),
    http.get(`/api/bookings/${bookingId}/reminder-text`, () => HttpResponse.json({ text: reminder, phone: '9876543210' })),
  );
  open();
  const remind = await screen.findByRole('link', { name: 'Remind on WhatsApp' });
  expect(remind.getAttribute('href')!.startsWith('https://wa.me/919876543210?text=Dear')).toBe(true);
});

it('nothing overdue offers no reminder and says why once', async () => {
  server.use(
    http.get(`/api/parties/${clientId}/statement`, () => HttpResponse.json(statement(null))),
    http.get(`/api/bookings/${bookingId}/reminder-text`, () => HttpResponse.json({ code: 'NOTHING_OVERDUE', message: ERROR_MESSAGES.NOTHING_OVERDUE }, { status: 409 })),
  );
  open();
  expect(await screen.findByText(ERROR_MESSAGES.NOTHING_OVERDUE)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Remind on WhatsApp' })).toBeNull();
  expectEachMessageOnce(document.body);
});

it('with no overdue stage it does not ask for a reminder', async () => {
  let asked = 0;
  const notOverdue = { ...payments, rows: payments.rows.map((r) => ({ ...r, overdue: false })) };
  server.use(
    http.get(`/api/parties/${clientId}/statement`, () => HttpResponse.json(statement(null))),
    http.get(`/api/bookings/${bookingId}/stage-payments`, () => HttpResponse.json(notOverdue)),
    http.get(`/api/bookings/${bookingId}/reminder-text`, () => {
      asked++;
      return HttpResponse.json({ code: 'NOTHING_OVERDUE', message: ERROR_MESSAGES.NOTHING_OVERDUE }, { status: 409 });
    }),
  );
  open();
  expect(await screen.findByText(ERROR_MESSAGES.NOTHING_OVERDUE)).toBeTruthy();
  expect(asked).toBe(0);
  expectEachMessageOnce(document.body);
});

it('on a phone each receivables card offers Remind on WhatsApp', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })));
  try {
    const zero = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
    server.use(
      http.get('/api/sales/receivables', () => HttpResponse.json({
        asOf: '2026-12-22',
        clients: [{ ...zero, d31_60: 30_000_000, partyId: clientId, name: 'Fictional Verma', phone: null, totalPaise: 30_000_000, unappliedPaise: 0, oldestDate: '2026-12-08', advancePaise: 0, bookingNos: ['BK/26-27/007'], remindBookingId: bookingId }],
        totals: { ...zero, d31_60: 30_000_000, totalPaise: 30_000_000, unappliedPaise: 0, advancePaise: 0 },
      })),
    );
    renderApp('/receivables');
    expect(await screen.findByRole('button', { name: 'Remind on WhatsApp' })).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reads the client's whole account, since demands carry no project", async () => {
  let query = '';
  server.use(
    http.get(`/api/parties/${clientId}/statement`, ({ request }) => {
      query = new URL(request.url).search;
      return HttpResponse.json(statement(null));
    }),
    http.get(`/api/bookings/${bookingId}/reminder-text`, () => HttpResponse.json({ text: reminder, phone: null })),
  );
  open();
  await screen.findByRole('link', { name: 'Remind on WhatsApp' });
  expect(query).toContain('from=');
  expect(query).not.toContain('projectId');
});

it("Pass 12, 4.10: a works booking's running bill is listed with its stages", async () => {
  const withBill: DemandPayments = {
    ...payments,
    rows: [...payments.rows, { kind: 'bill', name: 'Running bill 1', label: 'running bill 1', amountPaise: 566_400, invoiceId: newId(), invoiceNo: 'SI/26-27/0003', demandedOn: '2026-12-20', dueDate: '2026-12-20', outstandingPaise: 566_400, paid: false, overdue: true }],
  };
  server.use(
    http.get(`/api/bookings/${bookingId}/stage-payments`, () => HttpResponse.json(withBill)),
    http.get(`/api/parties/${clientId}/statement`, () => HttpResponse.json(statement(null))),
    http.get(`/api/bookings/${bookingId}/reminder-text`, () => HttpResponse.json({ text: reminder, phone: null })),
  );
  open();
  const stages = await screen.findByRole('table', { name: 'Stages of BK/26-27/007' });
  expect(within(stages).getAllByRole('row').at(-1)!.textContent).toMatch(/Running bill 1.*₹5,664 due/);
});
