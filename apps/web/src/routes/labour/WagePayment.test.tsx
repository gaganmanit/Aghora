import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { WageSheetDetail } from './types';

const server = setupServer(),
  accountant = user('accountant'),
  voucherId = newId();
let me = accountant,
  paid: unknown,
  sheet: WageSheetDetail;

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
  server.use(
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
