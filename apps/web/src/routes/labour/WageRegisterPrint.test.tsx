import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { WageSheetDetail } from './types';

// Pass 8, 4.1 (research L1): the wage register to print and sign, and a slip per labourer.
const server = setupServer();
let sheet: WageSheetDetail;
const bablu = newId();

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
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
    paymentVoucher: { id: newId(), docNo: 'PV/26-27/00011', status: 'posted' },
    lines: [
      { lineNo: 1, partyId: newId(), partyName: 'Fictional Ajay', presentDays: 6, halfDays: 0, days: '6.0', otHours: '0.0', dailyRatePaise: 70_000, otPaise: 0, amountPaise: 420_000, setOffPaise: 0, netPaidPaise: 420_000 },
      { lineNo: 2, partyId: bablu, partyName: 'Fictional Bablu', presentDays: 6, halfDays: 2, days: '7.0', otHours: '0.0', dailyRatePaise: 50_000, otPaise: 0, amountPaise: 350_000, setOffPaise: 100_000, netPaidPaise: 250_000 },
      { lineNo: 3, partyId: newId(), partyName: 'Fictional Chhotu', presentDays: 7, halfDays: 0, days: '7.0', otHours: '0.0', dailyRatePaise: 40_000, otPaise: 0, amountPaise: 280_000, setOffPaise: 0, netPaidPaise: 280_000 },
    ],
    history: [],
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/wage-sheets/:id', () => HttpResponse.json(sheet)),
    http.get('/api/wage-sheets/:id/slip-text/:partyId', ({ params }) =>
      HttpResponse.json(params.partyId === bablu ? { text: 'Wages 14 Dec 2026–20 Dec 2026 at Shivaji Nagar Villa: 7 days', phone: '9876500011' } : { text: 'x', phone: null })),
  );
});

const register = async () => {
  renderApp(`/labour/wage-sheets/${sheet.id}/print`);
  return screen.findByRole('table', { name: 'Wage register' });
};

it('one row per labourer and the sheet total', async () => {
  const table = await register();
  const body = within(table).getAllByRole('row').filter((r) => r.closest('tbody'));
  expect(body).toHaveLength(3);
  expect(within(body[1]!).getByText('Fictional Bablu')).toBeTruthy();
  const foot = table.querySelector('tfoot')!;
  expect(within(foot as HTMLElement).getByText('₹10,500.00')).toBeTruthy();
  expect(within(foot as HTMLElement).getByText('₹9,500.00')).toBeTruthy();
  expect(screen.getByText(/Paid in cash on/)).toBeTruthy();
  for (const h of ['No.', 'Name', 'Present', 'Half', 'OT hours', 'Rate', 'Wages', 'Advance set off', 'Net paid', 'Signature or thumb']) {
    expect(within(table).getByRole('columnheader', { name: h })).toBeTruthy();
  }
  expectEachMessageOnce(document.body);
});

it('signature column is empty', async () => {
  const table = await register();
  const heads = within(table).getAllByRole('columnheader').map((h) => h.textContent);
  const col = heads.indexOf('Signature or thumb');
  for (const row of within(table).getAllByRole('row').filter((r) => r.closest('tbody'))) {
    expect(row.querySelectorAll('td')[col]!.textContent).toBe('');
  }
});

it("each labourer's slip opens WhatsApp with their own number", async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  await register();
  await userEvent.click(screen.getByRole('button', { name: 'Send slip to Fictional Bablu on WhatsApp' }));
  await vi.waitFor(() => expect(open).toHaveBeenCalled());
  expect(String(open.mock.calls[0]![0])).toMatch(/^https:\/\/wa\.me\/919876500011\?text=Wages/);
  open.mockRestore();
});

// Pass 13, 1.7 (research D1): the switch sends one slip in Hindi; the next goes in the labourer's own language.
it('the हिंदी switch sends the next slip in Hindi, then goes back to their language', async () => {
  window.innerWidth = 390;
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const asked: string[] = [];
  server.use(
    http.get('/api/wage-sheets/:id/slip-text/:partyId', ({ request }) => {
      const lang = new URL(request.url).searchParams.get('lang');
      asked.push(lang ?? 'own');
      return HttpResponse.json(lang === 'hi'
        ? { text: 'मज़दूरी 14 Dec 2026–20 Dec 2026, Shivaji Nagar Villa: 7 दिन', phone: '9876500011', lang: 'hi' }
        : { text: 'Wages 14 Dec 2026–20 Dec 2026 at Shivaji Nagar Villa: 7 days', phone: '9876500011', lang: 'en' });
    }),
  );
  await register();
  const group = screen.getByRole('radiogroup', { name: 'Language of this message' });
  expect(within(group).getByRole('radio', { name: 'Their language' }).getAttribute('aria-checked')).toBe('true');
  await userEvent.click(within(group).getByRole('radio', { name: 'हिंदी' }));
  await userEvent.click(screen.getByRole('button', { name: 'Send slip to Fictional Bablu on WhatsApp' }));
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  expect(decodeURIComponent(String(open.mock.calls[0]![0]))).toContain('मज़दूरी');
  // One message only: the switch is back on the labourer's own language.
  await vi.waitFor(() => expect(within(group).getByRole('radio', { name: 'Their language' }).getAttribute('aria-checked')).toBe('true'));
  await userEvent.click(screen.getByRole('button', { name: 'Send slip to Fictional Bablu on WhatsApp' }));
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  expect(asked).toEqual(['hi', 'own']);
  expectEachMessageOnce(document.body);
  open.mockRestore();
});
