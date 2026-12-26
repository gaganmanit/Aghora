import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 8, 3.6: retention held per contractor and site, when it falls due, and Release. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const GUPTA = newId(), VERMA = newId();
const rows = [
  { partyId: GUPTA, partyName: 'Gupta Masonry', projectId: PROJECT.id, projectCode: PROJECT.code, heldPaise: 4_500_000, waitingPaise: 0, allOrdersClosed: true, lastClosedOn: '2026-10-01', dlpEndsOn: '2026-12-31', dueOn: '2026-12-31', openSnags: 1, openDlpTickets: 0 },
  { partyId: VERMA, partyName: 'Verma Plaster', projectId: PROJECT.id, projectCode: PROJECT.code, heldPaise: 2_000_000, waitingPaise: 0, allOrdersClosed: false, lastClosedOn: null, dlpEndsOn: '2026-12-31', dueOn: null, openSnags: 0, openDlpTickets: 0 },
];
let released: Record<string, unknown>[] = [];

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  released = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/contracts/retention-held', () => HttpResponse.json({ rows })),
    http.post('/api/contracts/retention-held/release', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      released.push(body);
      if (!body.reason) return HttpResponse.json({ code: 'OPEN_SNAGS_REASON', message: ERROR_MESSAGES.OPEN_SNAGS_REASON }, { status: 422 });
      return HttpResponse.json({ id: newId(), type: 'payment', status: 'draft' }, { status: 201 });
    }),
    http.get('/api/vouchers/:id', () => HttpResponse.json({ code: 'STOP', message: 'Voucher page not needed in this test.' }, { status: 404 })),
  );
});

it('lists what is held, when it is due, and open snags', async () => {
  const { container } = renderApp('/retention-held');
  const table = within(await screen.findByRole('table', { name: 'Retention held' }));
  const gupta = within(table.getByText('Gupta Masonry').closest('tr')!);
  expect(gupta.getByText('₹45,000.00')).toBeTruthy();
  expect(gupta.getByText('31 Dec 2026')).toBeTruthy();
  expect(gupta.getByText('1 open snag')).toBeTruthy();
  const verma = within(table.getByText('Verma Plaster').closest('tr')!);
  expect(verma.getByText('Order still open')).toBeTruthy();
  expectEachMessageOnce(container);
});

it('release with an open snag asks why, then drafts the voucher', async () => {
  const { container } = renderApp('/retention-held');
  const table = within(await screen.findByRole('table', { name: 'Retention held' }));
  const gupta = within(table.getByText('Gupta Masonry').closest('tr')!);
  await userEvent.click(gupta.getByRole('button', { name: 'Release' }));
  const d = within(await screen.findByRole('dialog', { name: 'Release retention to Gupta Masonry' }));
  expect((d.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('45000.00');
  await userEvent.selectOptions(d.getByLabelText('Pay from'), ACCOUNTS.bank.id);
  const make = d.getByRole('button', { name: 'Make payment voucher' });
  // An open snag: the reason is needed before the voucher can be made.
  expect((make as HTMLButtonElement).disabled).toBe(true);
  await userEvent.type(d.getByLabelText(/^Why release now/), 'Sill crack is cosmetic');
  await userEvent.click(make);
  await waitFor(() => expect(released).toHaveLength(1));
  expect(released[0]).toMatchObject({ partyId: GUPTA, projectId: PROJECT.id, cashBankAccountId: ACCOUNTS.bank.id, amountPaise: 4_500_000, reason: 'Sill crack is cosmetic' });
  expectEachMessageOnce(container);
});

it('a release already waiting is shown and not offered again (M-6)', async () => {
  server.use(http.get('/api/contracts/retention-held', () => HttpResponse.json({ rows: [{ ...rows[0]!, waitingPaise: 3_000_000 }] })));
  renderApp('/retention-held');
  const table = within(await screen.findByRole('table', { name: 'Retention held' }));
  const gupta = within(table.getByText('Gupta Masonry').closest('tr')!);
  expect(gupta.getByText('₹30,000 release waiting')).toBeTruthy();
  await userEvent.click(gupta.getByRole('button', { name: 'Release' }));
  const d = within(await screen.findByRole('dialog', { name: 'Release retention to Gupta Masonry' }));
  expect((d.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('15000.00');
});
