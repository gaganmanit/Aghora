import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { WageSheetDetail, WageSheetPayable } from './types';

const server = setupServer(),
  accountant = user('accountant'),
  voucherId = newId();
let me = accountant,
  paid: unknown,
  confirmed: boolean,
  sheet: WageSheetDetail,
  payable: WageSheetPayable;

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  me = accountant;
  paid = undefined;
  confirmed = false;
  sheet = {
    id: newId(),
    projectId: PROJECT.id,
    projectCode: 'P001',
    projectName: 'Shivaji Nagar Villa',
    fromDate: '2026-12-14',
    toDate: '2026-12-20',
    hoursPerDay: '8',
    otMultiplier: '1',
    totalPaise: 1_050_000,
    status: 'posted',
    docNo: 'WS/26-27/00004',
    createdBy: newId(),
    createdByName: 'Manager M',
    createdByRole: 'manager',
    paymentVoucher: null,
    lines: [
      { lineNo: 1, partyId: newId(), partyName: 'Ajay', presentDays: 6, halfDays: 0, days: '6.0', otHours: '0.0', dailyRatePaise: 70_000, otPaise: 0, amountPaise: 420_000 },
      { lineNo: 2, partyId: newId(), partyName: 'Bablu', presentDays: 7, halfDays: 0, days: '7.0', otHours: '0.0', dailyRatePaise: 50_000, otPaise: 0, amountPaise: 350_000 },
      { lineNo: 3, partyId: newId(), partyName: 'Chhotu', presentDays: 7, halfDays: 0, days: '7.0', otHours: '0.0', dailyRatePaise: 40_000, otPaise: 0, amountPaise: 280_000 },
    ],
    history: [],
  };
  payable = {
    legacy: false,
    confirmedBy: null,
    confirmedAt: null,
    payPaise: 1_050_000,
    setOffPaise: 100_000,
    paidEarlier: false,
    lines: sheet.lines.map((l) => ({ partyId: l.partyId, partyName: l.partyName, wagePaise: l.amountPaise, paidPaise: 0, waitingPaise: 0, payPaise: l.amountPaise, advancePaise: l.partyName === 'Bablu' ? 100_000 : 0 })),
    earlierPayments: [],
  };
  server.use(
    http.get('/api/wage-sheets/:id/payable', () => HttpResponse.json(payable)),
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/wage-sheets/:id', () => HttpResponse.json(sheet)),
    http.post('/api/wage-sheets/:id/pay', async ({ request }) => {
      paid = await request.json();
      return HttpResponse.json({ id: voucherId, type: 'payment', status: 'draft', docNo: null }, { status: 201 });
    }),
    http.post('/api/wage-sheets/:id/confirm-earlier-payments', () => {
      confirmed = true;
      return HttpResponse.json({ ...sheet, earlierPaymentsConfirmedBy: me.id, earlierPaymentsConfirmedAt: '2026-12-22T05:00:00.000Z', earlierPaymentsConfirmedByName: 'Owner O' });
    }),
    http.get('/api/vouchers/:id', () => HttpResponse.json({ code: 'STOP', message: 'Voucher page not needed in this test.' }, { status: 404 })),
  );
});

it('pays a posted sheet in one voucher with advances set off', async () => {
  const { container } = renderApp(`/labour/wage-sheets/${sheet.id}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Pay this wage sheet' }));
  const dialog = await screen.findByRole('dialog', { name: 'Pay this wage sheet' });
  const d = within(dialog);
  await userEvent.selectOptions(await d.findByLabelText('Pay from'), ACCOUNTS.bank.id);
  expect(d.getByRole('checkbox', { name: /Set off open advances/ })).toHaveProperty('checked', true);
  await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
  await waitFor(() => expect(paid).toEqual({ cashBankAccountId: ACCOUNTS.bank.id, setOffAdvances: true }));
  expectEachMessageOnce(container);
});

it('a sheet being paid links its voucher instead of offering pay', async () => {
  sheet = { ...sheet, paymentVoucher: { id: voucherId, docNo: 'PV/26-27/00031', status: 'posted' } };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  const link = await screen.findByRole('link', { name: 'Paid by PV/26-27/00031' });
  expect(link.getAttribute('href')).toBe(`/vouchers/${voucherId}`);
  expect(screen.queryByRole('button', { name: 'Pay this wage sheet' })).toBeNull();
});

it('not offered before the sheet is approved', async () => {
  sheet = { ...sheet, status: 'verified', docNo: null };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  await screen.findByRole('heading', { name: /Wage sheet/ });
  expect(screen.queryByRole('button', { name: 'Pay this wage sheet' })).toBeNull();
});

it('a manager cannot make payment vouchers', async () => {
  me = user('manager');
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  await screen.findByRole('heading', { name: /Wage sheet/ });
  expect(screen.queryByRole('button', { name: 'Pay this wage sheet' })).toBeNull();
});

it('pays only what is still owed, and shows paid already and waiting for approval apart', async () => {
  payable = {
    ...payable,
    payPaise: 420_000,
    lines: payable.lines.map((l) =>
      l.partyName === 'Chhotu' ? { ...l, paidPaise: 280_000, payPaise: 0 } : l.partyName === 'Bablu' ? { ...l, waitingPaise: 350_000, payPaise: 0 } : l,
    ),
  };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Pay this wage sheet' }));
  const d = within(await screen.findByRole('dialog', { name: 'Pay this wage sheet' }));
  expect(await d.findByText('₹4,200.00 still owed to 1 labourer, in one payment voucher.')).toBeTruthy();
  expect(d.getByRole('columnheader', { name: 'Paid already' })).toBeTruthy();
  expect(d.getByRole('columnheader', { name: 'Waiting for approval' })).toBeTruthy();
  // Wage ₹2,800, all of it paid already by posted vouchers.
  const chhotu = within(d.getByRole('row', { name: /Chhotu/ }));
  expect(chhotu.getAllByText('₹2,800.00')).toHaveLength(2);
  expect(chhotu.getByText('Paid')).toBeTruthy();
  // Wage ₹3,500, all of it on a voucher still waiting for approval: not "paid already".
  const bablu = within(d.getByRole('row', { name: /Bablu/ }));
  expect(bablu.getAllByText('₹3,500.00')).toHaveLength(2);
  expect(bablu.getByText('Waiting')).toBeTruthy();
});

it('a sheet from before Pass 7 waits for the owner to confirm the earlier payments', async () => {
  const earlier = newId();
  payable = { ...payable, legacy: true, earlierPayments: [{ voucherId: earlier, docNo: 'PV/26-27/00012', date: '2026-12-21', status: 'posted', partyId: sheet.lines[0]!.partyId, partyName: 'Ajay', amountPaise: 420_000 }] };
  sheet = { ...sheet, legacyPayment: true };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  // Only the owner gets the confirm action.
  await userEvent.click(await screen.findByRole('button', { name: 'Pay this wage sheet' }));
  expect(screen.queryByRole('button', { name: 'Confirm earlier payments checked' })).toBeNull();
  const d = within(await screen.findByRole('dialog', { name: 'Pay this wage sheet' }));
  expect(await d.findByText(/PV\/26-27\/00012/)).toBeTruthy();
  await userEvent.selectOptions(await d.findByLabelText('Pay from'), ACCOUNTS.bank.id);
  expect(d.getByText('The owner confirms these were checked before this sheet can be paid.')).toBeTruthy();
  expect((d.getByRole('button', { name: 'Make payment voucher' }) as HTMLButtonElement).disabled).toBe(true);
});

it('the owner confirms the earlier payments of a sheet from before Pass 7, after seeing them', async () => {
  me = user('owner');
  const earlier = newId();
  payable = { ...payable, legacy: true, earlierPayments: [{ voucherId: earlier, docNo: 'PV/26-27/00012', date: '2026-12-21', status: 'posted', partyId: sheet.lines[0]!.partyId, partyName: 'Ajay', amountPaise: 420_000 }] };
  sheet = { ...sheet, legacyPayment: true };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Confirm earlier payments checked' }));
  const d = within(await screen.findByRole('dialog', { name: 'Confirm earlier payments checked' }));
  expect(await d.findByText(/PV\/26-27\/00012/)).toBeTruthy();
  await userEvent.click(d.getByRole('button', { name: 'I have checked them' }));
  await waitFor(() => expect(confirmed).toBe(true));
});

it('once the owner has confirmed, the accountant pays a sheet from before Pass 7', async () => {
  payable = { ...payable, legacy: true, confirmedBy: newId(), confirmedAt: '2026-12-22T05:00:00.000Z' };
  sheet = { ...sheet, legacyPayment: true, earlierPaymentsConfirmedAt: '2026-12-22T05:00:00.000Z', earlierPaymentsConfirmedByName: 'Owner O' };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  expect(await screen.findByText('Owner O, 22 Dec 2026')).toBeTruthy();
  await userEvent.click(await screen.findByRole('button', { name: 'Pay this wage sheet' }));
  const d = within(await screen.findByRole('dialog', { name: 'Pay this wage sheet' }));
  expect(await d.findByText(/Confirmed by Owner O on 22 Dec 2026/)).toBeTruthy();
  await userEvent.selectOptions(await d.findByLabelText('Pay from'), ACCOUNTS.bank.id);
  await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
  await waitFor(() => expect(paid).toEqual({ cashBankAccountId: ACCOUNTS.bank.id, setOffAdvances: true }));
});

it('a sheet paid by earlier vouchers shows as paid and offers no pay', async () => {
  sheet = { ...sheet, paidEarlier: true };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  expect(await screen.findByText('Paid by earlier vouchers')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Pay this wage sheet' })).toBeNull();
});
