import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 11, 1.1: the opening balances screen. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');
const OPENING_ID = '00000000-0000-4000-8000-0000000000a1';

function opening(debitPaise: number, creditPaise: number) {
  return {
    opening: {
      id: OPENING_ID,
      docNo: null,
      asOf: '2026-12-01',
      status: 'draft',
      note: null,
      journalEntryId: null,
      createdBy: accountant.id,
      createdByRole: 'accountant',
      createdByName: 'Accountant (fictional)',
      updatedAt: '2026-12-20T10:00:00.000Z',
      postedAt: null,
      bySection: {
        cash_bank: { rows: [{ id: 'r1', lineNo: 1, accountId: ACCOUNTS.bank.id, partyId: null, projectId: null, debitPaise, creditPaise: 0, docNo: null, docDate: null, ref: {}, note: null }], debitPaise, creditPaise: 0 },
        party_dues: { rows: [], debitPaise: 0, creditPaise: 0 },
        partners: { rows: [{ id: 'r2', lineNo: 2001, accountId: null, partyId: 'p1', projectId: null, debitPaise: 0, creditPaise, docNo: null, docDate: null, ref: { ledger: 'capital' }, note: null }], debitPaise: 0, creditPaise },
        ledgers: { rows: [], debitPaise: 0, creditPaise: 0 },
      },
      debitPaise,
      creditPaise,
      differencePaise: debitPaise - creditPaise,
    },
    sections: ['cash_bank', 'party_dues', 'partners', 'ledgers'],
  };
}

let current: ReturnType<typeof opening>;

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json([...Object.values(PARTIES), { ...PARTIES.vendor, id: 'p1', type: 'partner', name: 'Mrs A. Sharma (fictional)' }])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/opening-balances/current', () => HttpResponse.json(current)),
  );
});

describe('opening balances', () => {
  it('the difference shows until it is zero and Submit waits', async () => {
    current = opening(10_000_000, 9_000_000);
    let saved: Record<string, unknown> | undefined;
    server.use(
      http.put(`/api/opening-balances/${OPENING_ID}/sections/partners`, async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        current = opening(10_000_000, 10_000_000);
        return HttpResponse.json(current);
      }),
    );
    renderApp('/opening-balances');
    const totals = await screen.findByRole('status', { name: 'Totals' });
    expect(totals.textContent).toContain('Difference ₹10,000.00');
    expect(totals.textContent).toContain('Submit waits until the difference is zero.');
    expect(totals.className).toContain('red');
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
    expect(screen.getByText('How old dues and the taxes on them are carried: CA to confirm.')).toBeTruthy();

    await userEvent.click(screen.getByRole('tab', { name: /Partners/ }));
    const amount = await screen.findByLabelText('Amount, row 1');
    await userEvent.clear(amount);
    await userEvent.type(amount, '100000');
    await userEvent.click(screen.getByRole('button', { name: 'Save partners' }));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved).toMatchObject({ expectedRevision: '2026-12-20T10:00:00.000Z', rows: [{ partyId: 'p1', creditPaise: 10_000_000, debitPaise: 0, ref: { ledger: 'capital' } }] });

    await waitFor(() => expect(screen.getByRole('status', { name: 'Totals' }).textContent).toContain('Difference ₹0.00'));
    expect(screen.getByRole('status', { name: 'Totals' }).className).toContain('emerald');
    expect(await screen.findByRole('button', { name: 'Submit' })).toBeTruthy();
  });

  it('each message once', async () => {
    current = opening(10_000_000, 10_000_000);
    server.use(
      http.post(`/api/opening-balances/${OPENING_ID}/submit`, () =>
        HttpResponse.json({ code: 'OPENING_NOT_BALANCED', message: "Debits and credits differ by ₹10,000. The opening posts only when they agree. Check the rows, or the partners' capital. Nothing is parked in a difference account." }, { status: 422 }),
      ),
    );
    renderApp('/opening-balances');
    await userEvent.click(await screen.findByRole('button', { name: 'Submit' }));
    expect(await screen.findByText(/Debits and credits differ by ₹10,000/)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('a manager reads it and cannot edit', async () => {
    current = opening(10_000_000, 10_000_000);
    server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))));
    renderApp('/opening-balances');
    const section = await screen.findByRole('region', { name: 'Cash and bank' });
    expect(within(section).queryByRole('button', { name: /Save/ })).toBeNull();
    expect(within(section).getByLabelText('Amount, row 1').matches(':disabled')).toBe(true);
  });

  it('no opening yet: the accountant starts one', async () => {
    current = { opening: null, sections: ['cash_bank', 'party_dues', 'partners', 'ledgers'] } as never;
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/opening-balances', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(opening(0, 0), { status: 201 });
      }),
    );
    renderApp('/opening-balances');
    await userEvent.type(await screen.findByLabelText(/Start date/), '2026-12-01');
    await userEvent.click(screen.getByRole('button', { name: 'Start the opening' }));
    await waitFor(() => expect(body).toMatchObject({ asOf: '2026-12-01', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }));
  });
});
