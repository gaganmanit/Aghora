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
    payPaise: 1_050_000,
    setOffPaise: 100_000,
    paidEarlier: false,
    lines: sheet.lines.map((l) => ({ partyId: l.partyId, partyName: l.partyName, wagePaise: l.amountPaise, paidPaise: 0, payPaise: l.amountPaise, advancePaise: l.partyName === 'Bablu' ? 100_000 : 0 })),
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

it('pays only what is still owed, and shows what earlier vouchers paid', async () => {
  payable = {
    ...payable,
    payPaise: 770_000,
    lines: payable.lines.map((l) => (l.partyName === 'Chhotu' ? { ...l, paidPaise: 280_000, payPaise: 0 } : l)),
  };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Pay this wage sheet' }));
  const d = within(await screen.findByRole('dialog', { name: 'Pay this wage sheet' }));
  expect(await d.findByText('₹7,700.00 still owed to 2 labourers, in one payment voucher.')).toBeTruthy();
  const chhotu = within(d.getByRole('row', { name: /Chhotu/ }));
  // Wage ₹2,800, all of it paid already.
  expect(chhotu.getAllByText('₹2,800.00')).toHaveLength(2);
  expect(chhotu.getByText('Paid')).toBeTruthy();
});

it('a sheet from before Pass 7 needs the owner to confirm after checking earlier payments', async () => {
  const earlier = newId();
  payable = { ...payable, legacy: true, earlierPayments: [{ voucherId: earlier, docNo: 'PV/26-27/00012', date: '2026-12-21', status: 'posted', partyId: sheet.lines[0]!.partyId, partyName: 'Ajay', amountPaise: 420_000 }] };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Pay this wage sheet' }));
  const d = within(await screen.findByRole('dialog', { name: 'Pay this wage sheet' }));
  expect(await d.findByText(/PV\/26-27\/00012/)).toBeTruthy();
  await userEvent.selectOptions(await d.findByLabelText('Pay from'), ACCOUNTS.bank.id);
  // The accountant cannot confirm: only the owner.
  expect(d.getByText('Only the owner can confirm and pay this sheet.')).toBeTruthy();
  expect((d.getByRole('button', { name: 'Make payment voucher' }) as HTMLButtonElement).disabled).toBe(true);
});

it('the owner confirms a sheet from before Pass 7', async () => {
  me = user('owner');
  payable = { ...payable, legacy: true };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Pay this wage sheet' }));
  const d = within(await screen.findByRole('dialog', { name: 'Pay this wage sheet' }));
  await userEvent.selectOptions(await d.findByLabelText('Pay from'), ACCOUNTS.bank.id);
  expect((d.getByRole('button', { name: 'Make payment voucher' }) as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(d.getByRole('checkbox', { name: /I have checked the earlier payments/ }));
  await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
  await waitFor(() => expect(paid).toEqual({ cashBankAccountId: ACCOUNTS.bank.id, setOffAdvances: true, confirmEarlierPayments: true }));
});

it('a sheet paid by earlier vouchers shows as paid and offers no pay', async () => {
  sheet = { ...sheet, paidEarlier: true };
  renderApp(`/labour/wage-sheets/${sheet.id}`);
  expect(await screen.findByText('Paid by earlier vouchers')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Pay this wage sheet' })).toBeNull();
});
